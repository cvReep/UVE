// Publishing orchestration. Nothing is ever posted without an explicit, typed
// confirmation from the person, and a post is only marked "published" after the
// platform returns an id for it.
import fs from 'node:fs';
import {enqueue} from '../jobs';
import {getProject, httpError, mutateProject} from '../services/projects';
import {uid} from '../../shared/timeline';
import type {PublishRecord} from '../../shared/types';
import {vault, issueConfirmation, checkConfirmation, createOAuthState, consumeOAuthState, type Platform} from './vault';
import {youtubeAuthUrl, youtubeConfigured, youtubeExchange, youtubeChannel, youtubeUpload, youtubeStatus, youtubeSetThumbnail, youtubeRevoke, youtubeRedirect, YT_SCOPES, PlatformError, youtubeAnalytics} from './youtube';
import {instagramAuthUrl, instagramConfigured, instagramExchange, instagramMe, instagramPublishReel, instagramRedirect, IG_SCOPES, instagramInsights} from './instagram';
import {config, dirs} from '../config';
import path from 'node:path';
import type {MetricRow} from '../../shared/engine/trends';

export const CONFIRM_PHRASE = 'PUBLISH';

export function connectionsStatus() {
  const conns = vault.connections();
  return {
    youtube: {
      configured: youtubeConfigured(), connected: !!conns.youtube, account: conns.youtube ?? null, redirectUri: youtubeRedirect(), scopes: YT_SCOPES,
      setup: youtubeConfigured() ? null : [
        'Google Cloud Console → create a project → enable “YouTube Data API v3” and “YouTube Analytics API”.',
        'OAuth consent screen → External → add yourself as a test user; add the scopes youtube.upload, youtube.readonly, yt-analytics.readonly.',
        `Credentials → Create OAuth client ID → “Web application” → Authorized redirect URI: ${youtubeRedirect()}`,
        'Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env and restart.',
        'Note: until Google audits your project, API uploads are locked to private visibility.',
      ],
    },
    instagram: {
      configured: instagramConfigured(), connected: !!conns.instagram, account: conns.instagram ?? null, redirectUri: instagramRedirect(), scopes: IG_SCOPES,
      httpsRequired: !config.publicBaseUrl.startsWith('https://'),
      setup: instagramConfigured() ? null : [
        'Convert your Instagram account to Professional (Creator or Business).',
        'developers.facebook.com → Create app → add the “Instagram” product → “API setup with Instagram login”.',
        `Business login settings → OAuth redirect URI: ${instagramRedirect()} (Meta requires HTTPS — run a tunnel such as cloudflared and set UVE_PUBLIC_BASE_URL).`,
        'App roles → Instagram Testers → add your account, then accept the invite in Instagram (Settings → Apps and websites).',
        'Put INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET (the Instagram app id/secret) in .env and restart.',
      ],
    },
  };
}

export function startConnect(platform: Platform, returnTo: string): string {
  if (platform === 'youtube') {
    if (!youtubeConfigured()) throw httpError(412, 'YouTube is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to .env (see Connections for the steps).');
    const s = createOAuthState('youtube', returnTo);
    return youtubeAuthUrl(s.state, s.challenge);
  }
  if (!instagramConfigured()) throw httpError(412, 'Instagram is not configured yet. Add INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET to .env (see Connections for the steps).');
  const s = createOAuthState('instagram', returnTo);
  return instagramAuthUrl(s.state);
}

export async function finishConnect(platform: Platform, query: {code?: string; state?: string; error?: string; error_description?: string}): Promise<string> {
  const {verifier, returnTo} = consumeOAuthState(query.state, platform);
  if (query.error) throw httpError(400, `${platform} authorization was declined: ${query.error_description ?? query.error}`);
  if (!query.code) throw httpError(400, 'Missing authorization code.');
  if (platform === 'youtube') {
    const tok = await youtubeExchange(query.code, verifier);
    const ch = await youtubeChannel(tok.accessToken);
    vault.save('youtube', tok, {platform, accountId: ch.id, accountName: ch.title, avatarUrl: ch.avatar, scopes: (tok.scope ?? '').split(' ').filter(Boolean), connectedAt: new Date().toISOString(), expiresAt: undefined});
  } else {
    const tok = await instagramExchange(query.code);
    const me = await instagramMe(tok.accessToken);
    vault.save('instagram', {...tok, userId: me.user_id ?? tok.userId}, {platform, accountId: me.user_id ?? me.id, accountName: `@${me.username}`, avatarUrl: me.profile_picture_url, scopes: (tok.scope ?? '').split(',').filter(Boolean), connectedAt: new Date().toISOString(), expiresAt: tok.expiresAt ? new Date(tok.expiresAt).toISOString() : undefined});
  }
  return returnTo;
}

export async function disconnect(platform: Platform) {
  if (platform === 'youtube') await youtubeRevoke();
  vault.remove(platform);
}

export function preparePublish(projectId: string, body: {exportId: string; postDraftId: string; platform: Platform; privacy?: 'private' | 'unlisted' | 'public'; shareToFeed?: boolean}) {
  const p = getProject(projectId);
  const exp = p.exports.find((e) => e.id === body.exportId);
  if (!exp || exp.state !== 'done' || !exp.file || !fs.existsSync(exp.file)) throw httpError(400, 'Choose a finished export first.');
  const draft = p.postDrafts.find((d) => d.id === body.postDraftId);
  if (!draft) throw httpError(400, 'Prepare the post details first.');
  const conn = vault.connection(body.platform);
  if (!conn) throw httpError(409, `${body.platform === 'youtube' ? 'YouTube' : 'Instagram'} is not connected. Open Connections to link your account — your export and copy-ready post details are still available to post manually.`, {needsConnection: body.platform});
  if (body.platform === 'instagram' && (exp.width ?? 0) > (exp.height ?? 0)) throw httpError(422, 'Instagram Reels must be vertical. Export a 9:16 cut.');
  const rec: PublishRecord = {
    id: uid('pub'), platform: body.platform, exportId: exp.id, postDraftId: draft.id, createdAt: new Date().toISOString(), state: 'pending-confirmation',
    message: 'Waiting for your explicit confirmation.', log: [{t: new Date().toISOString(), msg: 'Prepared — nothing has been sent yet.'}],
  };
  (rec as PublishRecord & {options?: unknown}).options = {privacy: body.privacy ?? draft.privacy, shareToFeed: body.shareToFeed ?? true};
  mutateProject(projectId, (d) => { d.publishes.unshift(rec); });
  const token = issueConfirmation(rec.id);
  return {
    publish: rec, confirmToken: token, confirmPhrase: CONFIRM_PHRASE,
    preview: {
      account: conn.accountName, platform: body.platform, title: draft.title, description: body.platform === 'youtube' ? draft.description : draft.caption,
      privacy: body.privacy ?? draft.privacy, file: path.basename(exp.file), size: exp.size, duration: exp.duration, width: exp.width, height: exp.height, thumbnailUrl: draft.thumbnailUrl,
    },
  };
}

export function confirmPublish(projectId: string, publishId: string, body: {confirmToken?: string; typed?: string}) {
  const p = getProject(projectId);
  const rec = p.publishes.find((x) => x.id === publishId);
  if (!rec) throw httpError(404, 'Publish request not found.');
  if (rec.state !== 'pending-confirmation') throw httpError(409, `This request is already ${rec.state}.`);
  if (body.typed !== CONFIRM_PHRASE) throw httpError(400, `Type ${CONFIRM_PHRASE} to confirm.`);
  if (!checkConfirmation(publishId, body.confirmToken)) throw httpError(403, 'Confirmation expired or invalid. Prepare the post again.');
  const exp = p.exports.find((e) => e.id === rec.exportId)!;
  const draft = p.postDrafts.find((d) => d.id === rec.postDraftId)!;
  const opts = (rec as PublishRecord & {options?: {privacy: 'private' | 'unlisted' | 'public'; shareToFeed: boolean}}).options ?? {privacy: 'private' as const, shareToFeed: true};
  const update = (patch: Partial<PublishRecord>, msg?: string) => mutateProject(projectId, (d) => {
    d.publishes = d.publishes.map((x) => (x.id === publishId ? {...x, ...patch, log: msg ? [...x.log, {t: new Date().toISOString(), msg}] : x.log} : x));
  });
  update({state: 'uploading', message: 'Uploading…'}, 'Confirmed by you. Upload started.');
  return enqueue('publish', `Publish to ${rec.platform}`, async (ctx) => {
    try {
      if (rec.platform === 'youtube') {
        const res = await youtubeUpload(exp.file!, {title: draft.title, description: draft.description, tags: draft.hashtags, privacy: opts.privacy}, (pr) => ctx.progress(pr * 0.8, 'uploading'));
        update({state: 'processing', remoteId: res.id, permalink: `https://youtu.be/${res.id}`, message: `YouTube accepted the upload (status: ${res.uploadStatus}, ${res.privacyStatus}).`}, `YouTube returned video id ${res.id}.`);
        if (draft.thumbnailUrl) {
          const thumbFile = path.join(dirs.renders, draft.thumbnailUrl.replace(/^\/media\/renders\//, ''));
          if (fs.existsSync(thumbFile)) { const warn = await youtubeSetThumbnail(res.id, thumbFile); if (warn) update({}, warn); else update({}, 'Custom thumbnail set.'); }
        }
        for (let i = 0; i < 60; i++) {
          const st = await youtubeStatus(res.id);
          if (!st) break;
          if (st.status.uploadStatus === 'rejected' || st.status.uploadStatus === 'failed') {
            update({state: 'failed', message: `YouTube ${st.status.uploadStatus} the video: ${st.status.rejectionReason ?? st.status.failureReason ?? 'no reason given'}`}, 'Platform reported failure.');
            return {ok: false};
          }
          if (st.status.uploadStatus === 'processed' || st.processingDetails?.processingStatus === 'succeeded') {
            update({state: 'published', message: `Live on YouTube as ${st.status.privacyStatus}.`}, 'YouTube finished processing.');
            return {ok: true, id: res.id};
          }
          ctx.progress(0.8 + i / 300, 'YouTube processing');
          await new Promise((r) => setTimeout(r, 5000));
        }
        update({state: 'published', message: 'Uploaded; YouTube is still processing — check YouTube Studio for the final status.'}, 'Stopped polling after 5 minutes.');
        return {ok: true, id: res.id};
      }
      const res = await instagramPublishReel(exp.file!, draft.caption, {shareToFeed: opts.shareToFeed, thumbOffsetMs: draft.thumbnailTime * 1000}, (stage, pr) => { ctx.progress(pr, stage); });
      update({state: 'published', remoteId: res.mediaId, permalink: res.permalink, message: 'Published to Instagram.'}, `Instagram returned media id ${res.mediaId}.`);
      return {ok: true, id: res.mediaId};
    } catch (e) {
      const err = e as PlatformError;
      update({state: 'failed', message: `${err.message}${err.hint ? ` — ${err.hint}` : ''}`}, 'Failed. Nothing further was sent.');
      throw e;
    }
  }, {ref: {projectId, publishId}});
}

export function cancelPublish(projectId: string, publishId: string) {
  mutateProject(projectId, (d) => { d.publishes = d.publishes.map((x) => (x.id === publishId && x.state === 'pending-confirmation' ? {...x, state: 'cancelled', message: 'Cancelled by you.'} : x)); });
}

/** Pull measured analytics from connected accounts into the Trend Lab. */
export async function syncAnalytics(platform: Platform): Promise<MetricRow[]> {
  const now = new Date().toISOString();
  if (platform === 'youtube') {
    const r = await youtubeAnalytics(180);
    return (r.rows as Record<string, unknown>[]).map((row) => ({
      id: `yt_${row.video}`, title: row.title as string | undefined, url: `https://www.youtube.com/watch?v=${row.video}`, publishedAt: row.publishedAt as string | undefined, platform: 'youtube',
      values: Object.fromEntries(Object.entries(row).filter(([, v]) => typeof v === 'number')) as unknown as Record<string, number>, source: 'youtube-analytics' as const, importedAt: now,
    }));
  }
  const r = await instagramInsights(30);
  return r.rows.map((row) => ({
    id: `ig_${row.id}`, title: row.title as string | undefined, url: row.permalink as string | undefined, publishedAt: row.publishedAt as string | undefined, platform: 'instagram',
    values: Object.fromEntries(Object.entries(row).filter(([, v]) => typeof v === 'number')) as Record<string, number>, source: 'instagram-insights' as const, importedAt: now,
  }));
}
