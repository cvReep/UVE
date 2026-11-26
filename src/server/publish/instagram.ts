// Instagram API with Instagram Login (professional accounts) — official OAuth
// and Content Publishing (Reels via resumable upload, so no public URL needed).
import fs from 'node:fs';
import {config} from '../config';
import {vault, type StoredToken} from './vault';
import {PlatformError} from './youtube';

export const IG_SCOPES = ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_insights'];
export const instagramRedirect = () => `${config.publicBaseUrl}/api/connections/instagram/callback`;
export const instagramConfigured = () => !!(config.instagram.appId && config.instagram.appSecret);
const G = () => `https://graph.instagram.com/${config.instagram.graphVersion}`;

export function instagramAuthUrl(state: string): string {
  const q = new URLSearchParams({client_id: config.instagram.appId, redirect_uri: instagramRedirect(), response_type: 'code', scope: IG_SCOPES.join(','), state});
  return `https://www.instagram.com/oauth/authorize?${q}`;
}

function explain(j: {error?: {message?: string; code?: number; error_subcode?: number; error_user_msg?: string}}, status: number): PlatformError {
  const e = j.error ?? {};
  const hints: Record<number, string> = {
    190: 'The Instagram token expired or was revoked. Reconnect Instagram.',
    10: 'The app lacks the instagram_business_content_publish permission. In development mode, add your account as an Instagram Tester in the Meta app dashboard.',
    200: 'Permission denied. Reconnect and approve all requested permissions.',
    9: 'Instagram’s publishing limit was reached (rolling 24 h). Try again later.',
    4: 'Rate limited by Instagram. Wait a few minutes.',
  };
  return new PlatformError(`Instagram: ${e.error_user_msg ?? e.message ?? `HTTP ${status}`}`, hints[e.code ?? 0], status);
}

async function igJson<T>(r: Response): Promise<T> {
  const j = await r.json().catch(() => ({})) as T & {error?: unknown};
  if (!r.ok || (j as {error?: unknown}).error) throw explain(j as never, r.status);
  return j;
}

export async function instagramExchange(code: string): Promise<StoredToken> {
  const short = await igJson<{access_token: string; user_id: number | string; permissions?: string[] | string}>(await fetch('https://api.instagram.com/oauth/access_token', {
    method: 'POST', headers: {'content-type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({client_id: config.instagram.appId, client_secret: config.instagram.appSecret, grant_type: 'authorization_code', redirect_uri: instagramRedirect(), code: code.replace(/#_$/, '')}),
  }));
  const long = await igJson<{access_token: string; expires_in: number}>(await fetch(`https://graph.instagram.com/access_token?${new URLSearchParams({grant_type: 'ig_exchange_token', client_secret: config.instagram.appSecret, access_token: short.access_token})}`));
  return {accessToken: long.access_token, expiresAt: Date.now() + long.expires_in * 1000, userId: String(short.user_id), scope: Array.isArray(short.permissions) ? short.permissions.join(',') : short.permissions};
}

export async function instagramToken(): Promise<StoredToken> {
  const tok = vault.token('instagram');
  if (!tok) throw new PlatformError('Instagram is not connected.', 'Open Connections and connect an Instagram professional account.', 409);
  // Long-lived tokens last 60 days; refresh when under 7 days remain.
  if (tok.expiresAt && tok.expiresAt - Date.now() < 7 * 86400_000 && tok.expiresAt > Date.now()) {
    try {
      const r = await igJson<{access_token: string; expires_in: number}>(await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(tok.accessToken)}`));
      const next = {...tok, accessToken: r.access_token, expiresAt: Date.now() + r.expires_in * 1000};
      vault.updateToken('instagram', next);
      return next;
    } catch { /* fall through with current token */ }
  }
  if (tok.expiresAt && tok.expiresAt < Date.now()) throw new PlatformError('Instagram session expired.', 'Reconnect Instagram.', 401);
  return tok;
}

export async function instagramMe(token: string) {
  return igJson<{user_id: string; id: string; username: string; account_type?: string; profile_picture_url?: string}>(await fetch(`${G()}/me?fields=user_id,username,account_type,profile_picture_url&access_token=${encodeURIComponent(token)}`));
}

export async function instagramPublishReel(file: string, caption: string, opts: {shareToFeed: boolean; thumbOffsetMs?: number}, onStage: (stage: string, p: number) => void): Promise<{mediaId: string; permalink?: string}> {
  const tok = await instagramToken();
  const igUser = tok.userId;
  if (!igUser) throw new PlatformError('Instagram account id missing.', 'Reconnect Instagram.');
  // 0. publishing quota (rolling 24h)
  try {
    const lim = await igJson<{data?: {quota_usage: number; config?: {quota_total: number}}[]}>(await fetch(`${G()}/${igUser}/content_publishing_limit?fields=quota_usage,config&access_token=${encodeURIComponent(tok.accessToken)}`));
    const q = lim.data?.[0];
    if (q?.config && q.quota_usage >= q.config.quota_total) throw new PlatformError(`Instagram publishing limit reached (${q.quota_usage}/${q.config.quota_total} in 24 h).`);
  } catch (e) { if (e instanceof PlatformError && e.message.includes('limit reached')) throw e; }
  // 1. create a resumable REELS container
  onStage('creating container', 0.05);
  const params = new URLSearchParams({media_type: 'REELS', upload_type: 'resumable', caption: caption.slice(0, 2200), share_to_feed: String(opts.shareToFeed), access_token: tok.accessToken});
  if (opts.thumbOffsetMs) params.set('thumb_offset', String(Math.round(opts.thumbOffsetMs)));
  const container = await igJson<{id: string; uri?: string}>(await fetch(`${G()}/${igUser}/media`, {method: 'POST', body: params}));
  const uploadUri = container.uri ?? `https://rupload.facebook.com/ig-api-upload/${config.instagram.graphVersion}/${container.id}`;
  // 2. upload the bytes
  onStage('uploading', 0.15);
  const size = fs.statSync(file).size;
  const up = await fetch(uploadUri, {method: 'POST', headers: {authorization: `OAuth ${tok.accessToken}`, offset: '0', file_size: String(size)}, body: fs.readFileSync(file)});
  const upj = await up.json().catch(() => ({})) as {success?: boolean; debug_info?: {message?: string}};
  if (!up.ok || upj.success === false) throw new PlatformError(`Instagram upload failed: ${upj.debug_info?.message ?? `HTTP ${up.status}`}`);
  // 3. wait for processing
  onStage('processing on Instagram', 0.5);
  const started = Date.now();
  for (;;) {
    const st = await igJson<{status_code: string; status?: string}>(await fetch(`${G()}/${container.id}?fields=status_code,status&access_token=${encodeURIComponent(tok.accessToken)}`));
    if (st.status_code === 'FINISHED') break;
    if (st.status_code === 'ERROR' || st.status_code === 'EXPIRED') throw new PlatformError(`Instagram could not process the video: ${st.status ?? st.status_code}`, 'Check the export: H.264/AAC MP4, 9:16, 3 s – 15 min, ≤ 300 MB.');
    if (Date.now() - started > 15 * 60_000) throw new PlatformError('Instagram processing timed out after 15 minutes.');
    onStage('processing on Instagram', Math.min(0.85, 0.5 + (Date.now() - started) / 600_000));
    await new Promise((r) => setTimeout(r, 5000));
  }
  // 4. publish
  onStage('publishing', 0.9);
  const pub = await igJson<{id: string}>(await fetch(`${G()}/${igUser}/media_publish`, {method: 'POST', body: new URLSearchParams({creation_id: container.id, access_token: tok.accessToken})}));
  // 5. confirm it exists
  const media = await igJson<{id: string; permalink?: string}>(await fetch(`${G()}/${pub.id}?fields=id,permalink,timestamp&access_token=${encodeURIComponent(tok.accessToken)}`));
  return {mediaId: media.id, permalink: media.permalink};
}

/** Recent media + Reel insights for the connected account (measured). */
export async function instagramInsights(limit = 25) {
  const tok = await instagramToken();
  const list = await igJson<{data: {id: string; caption?: string; media_product_type?: string; timestamp: string; permalink: string; like_count?: number; comments_count?: number}[]}>(
    await fetch(`${G()}/${tok.userId}/media?fields=id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count&limit=${limit}&access_token=${encodeURIComponent(tok.accessToken)}`));
  const rows = [];
  for (const m of list.data) {
    const row: Record<string, string | number | undefined> = {id: m.id, title: m.caption?.split('\n')[0]?.slice(0, 80), publishedAt: m.timestamp, permalink: m.permalink, likes: m.like_count, comments: m.comments_count, type: m.media_product_type};
    if (m.media_product_type === 'REELS') {
      try {
        const ins = await igJson<{data: {name: string; values?: {value: number}[]; total_value?: {value: number}}[]}>(await fetch(`${G()}/${m.id}/insights?metric=reach,views,saved,shares,total_interactions,ig_reels_avg_watch_time&access_token=${encodeURIComponent(tok.accessToken)}`));
        for (const d of ins.data) row[d.name] = d.values?.[0]?.value ?? d.total_value?.value;
      } catch { /* some metrics unavailable for older media */ }
    }
    rows.push(row);
  }
  return {rows};
}
