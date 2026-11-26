// YouTube Data API v3 + YouTube Analytics API — official OAuth 2.0 integration.
import fs from 'node:fs';
import {config} from '../config';
import {vault, type StoredToken} from './vault';

export const YT_SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];
export const youtubeRedirect = () => `${config.publicBaseUrl}/api/connections/youtube/callback`;
export const youtubeConfigured = () => !!(config.google.clientId && config.google.clientSecret);

export class PlatformError extends Error {
  constructor(message: string, public hint?: string, public status?: number) { super(message); }
}

export function youtubeAuthUrl(state: string, challenge: string): string {
  const q = new URLSearchParams({
    client_id: config.google.clientId, redirect_uri: youtubeRedirect(), response_type: 'code', scope: YT_SCOPES.join(' '),
    access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenRequest(body: Record<string, string>): Promise<{access_token: string; refresh_token?: string; expires_in: number; scope?: string}> {
  const r = await fetch('https://oauth2.googleapis.com/token', {method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams(body)});
  const j = await r.json() as Record<string, unknown>;
  if (!r.ok) throw new PlatformError(`Google token exchange failed: ${j.error_description ?? j.error ?? r.status}`, 'Check GOOGLE_CLIENT_ID/SECRET and that the redirect URI is registered exactly.');
  return j as never;
}

export async function youtubeExchange(code: string, verifier: string): Promise<StoredToken> {
  const t = await tokenRequest({code, client_id: config.google.clientId, client_secret: config.google.clientSecret, redirect_uri: youtubeRedirect(), grant_type: 'authorization_code', code_verifier: verifier});
  return {accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date.now() + t.expires_in * 1000, scope: t.scope};
}

export async function youtubeAccessToken(): Promise<string> {
  const tok = vault.token('youtube');
  if (!tok) throw new PlatformError('YouTube is not connected.', 'Open Connections and connect your YouTube channel.', 409);
  if (tok.expiresAt && tok.expiresAt - 60_000 > Date.now()) return tok.accessToken;
  if (!tok.refreshToken) throw new PlatformError('YouTube session expired.', 'Reconnect YouTube.', 401);
  const t = await tokenRequest({client_id: config.google.clientId, client_secret: config.google.clientSecret, refresh_token: tok.refreshToken, grant_type: 'refresh_token'});
  const next = {...tok, accessToken: t.access_token, expiresAt: Date.now() + t.expires_in * 1000};
  vault.updateToken('youtube', next);
  return next.accessToken;
}

function explain(status: number, j: {error?: {message?: string; errors?: {reason?: string}[]}}): PlatformError {
  const reason = j.error?.errors?.[0]?.reason ?? '';
  const msg = j.error?.message ?? `HTTP ${status}`;
  const hints: Record<string, string> = {
    quotaExceeded: 'Your Google Cloud project has used its daily YouTube Data API quota (an upload costs ~1,600 units of the default 10,000). Try tomorrow or request more quota.',
    uploadLimitExceeded: 'The channel hit YouTube’s upload limit. Wait 24 hours.',
    youtubeSignupRequired: 'This Google account has no YouTube channel. Create one at youtube.com first.',
    forbidden: 'The connected account lacks permission. Reconnect and grant all requested scopes.',
    insufficientPermissions: 'Reconnect YouTube and approve the upload scope.',
  };
  return new PlatformError(`YouTube: ${msg}`, hints[reason] ?? (status === 401 ? 'Reconnect YouTube.' : undefined), status);
}

export async function youtubeChannel(token: string) {
  const r = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', {headers: {authorization: `Bearer ${token}`}});
  const j = await r.json() as {items?: {id: string; snippet: {title: string; thumbnails?: {default?: {url: string}}}}[]};
  if (!r.ok) throw explain(r.status, j as never);
  const ch = j.items?.[0];
  if (!ch) throw new PlatformError('No YouTube channel on this Google account.', 'Create a channel at youtube.com, then reconnect.');
  return {id: ch.id, title: ch.snippet.title, avatar: ch.snippet.thumbnails?.default?.url};
}

export interface YouTubeUpload {title: string; description: string; tags: string[]; privacy: 'private' | 'unlisted' | 'public'; categoryId?: string; madeForKids?: boolean}

export async function youtubeUpload(file: string, meta: YouTubeUpload, onProgress: (p: number) => void): Promise<{id: string; uploadStatus: string; privacyStatus: string}> {
  const token = await youtubeAccessToken();
  const size = fs.statSync(file).size;
  const init = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size), 'x-upload-content-type': 'video/mp4'},
    body: JSON.stringify({
      snippet: {title: meta.title.slice(0, 100), description: meta.description.slice(0, 5000), tags: meta.tags.map((t) => t.replace(/^#/, '')).slice(0, 30), categoryId: meta.categoryId ?? '22'},
      status: {privacyStatus: meta.privacy, selfDeclaredMadeForKids: !!meta.madeForKids},
    }),
  });
  if (!init.ok) throw explain(init.status, await init.json().catch(() => ({})));
  const location = init.headers.get('location');
  if (!location) throw new PlatformError('YouTube did not return an upload session.');
  const CHUNK = 8 * 1024 * 1024;
  const fd = fs.openSync(file, 'r');
  try {
    let offset = 0;
    while (offset < size) {
      const len = Math.min(CHUNK, size - offset);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, offset);
      const r = await fetch(location, {method: 'PUT', headers: {'content-length': String(len), 'content-range': `bytes ${offset}-${offset + len - 1}/${size}`}, body: buf});
      if (r.status === 308) {
        const range = r.headers.get('range');
        offset = range ? Number(range.split('-')[1]) + 1 : offset + len;
        onProgress(offset / size);
        continue;
      }
      const j = await r.json().catch(() => ({})) as {id?: string; status?: {uploadStatus: string; privacyStatus: string}};
      if (!r.ok) throw explain(r.status, j as never);
      onProgress(1);
      if (!j.id) throw new PlatformError('Upload finished but YouTube returned no video id.');
      return {id: j.id, uploadStatus: j.status?.uploadStatus ?? 'uploaded', privacyStatus: j.status?.privacyStatus ?? meta.privacy};
    }
  } finally { fs.closeSync(fd); }
  throw new PlatformError('Upload ended unexpectedly.');
}

export async function youtubeStatus(id: string) {
  const token = await youtubeAccessToken();
  const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status,processingDetails&id=${id}`, {headers: {authorization: `Bearer ${token}`}});
  const j = await r.json() as {items?: {status: {uploadStatus: string; privacyStatus: string; rejectionReason?: string; failureReason?: string}; processingDetails?: {processingStatus: string}}[]};
  if (!r.ok) throw explain(r.status, j as never);
  return j.items?.[0] ?? null;
}

export async function youtubeSetThumbnail(videoId: string, jpg: string): Promise<string | null> {
  const token = await youtubeAccessToken();
  const r = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${videoId}`, {method: 'POST', headers: {authorization: `Bearer ${token}`, 'content-type': 'image/jpeg'}, body: fs.readFileSync(jpg)});
  if (r.ok) return null;
  const j = await r.json().catch(() => ({}));
  return explain(r.status, j as never).message + ' (Custom thumbnails require a verified channel.)';
}

/** Per-video metrics for the connected channel (measured, from YouTube Analytics). */
export async function youtubeAnalytics(days = 90) {
  const token = await youtubeAccessToken();
  const end = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const q = new URLSearchParams({ids: 'channel==MINE', startDate: start, endDate: end, metrics: 'views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,likes,shares,comments,subscribersGained', dimensions: 'video', sort: '-views', maxResults: '50'});
  const r = await fetch(`https://youtubeanalytics.googleapis.com/v2/reports?${q}`, {headers: {authorization: `Bearer ${token}`}});
  const j = await r.json() as {columnHeaders?: {name: string}[]; rows?: (string | number)[][]};
  if (!r.ok) throw explain(r.status, j as never);
  const cols = (j.columnHeaders ?? []).map((c) => c.name);
  const rows = (j.rows ?? []).map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])) as Record<string, string | number>);
  const ids = rows.map((r) => String(r.video)).slice(0, 50);
  const meta = new Map<string, {title: string; publishedAt: string}>();
  if (ids.length) {
    const v = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,contentDetails&id=${ids.join(',')}`, {headers: {authorization: `Bearer ${token}`}});
    const vj = await v.json() as {items?: {id: string; snippet: {title: string; publishedAt: string}}[]};
    for (const it of vj.items ?? []) meta.set(it.id, {title: it.snippet.title, publishedAt: it.snippet.publishedAt});
  }
  return {range: {start, end}, rows: rows.map((r) => ({...r, title: meta.get(String(r.video))?.title, publishedAt: meta.get(String(r.video))?.publishedAt}))};
}

export async function youtubeRevoke() {
  const tok = vault.token('youtube');
  if (tok) await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(tok.refreshToken ?? tok.accessToken)}`, {method: 'POST'}).catch(() => null);
}
