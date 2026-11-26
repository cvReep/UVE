// Publishing authorization, token security and project-state API tests.
// Runs the real Fastify app against an isolated temporary data directory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uve-test-'));
process.env.UVE_DATA_DIR = tmp;
process.env.UVE_SECRET_KEY = '';
process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
process.env.INSTAGRAM_APP_ID = '';
process.env.INSTAGRAM_APP_SECRET = '';

const {buildApp} = await import('../src/server/app');
const {vault, encrypt, decrypt, createOAuthState, consumeOAuthState, issueConfirmation, checkConfirmation, safeReturnTo} = await import('../src/server/publish/vault');
const {projects} = await import('../src/server/store');
const {emptyCut} = await import('../src/shared/factory');

type App = Awaited<ReturnType<typeof buildApp>>;
let app: App;
const H = {host: '127.0.0.1:4317', 'x-uve-client': '1'};
beforeAll(async () => { app = await buildApp(); });
afterAll(async () => { await app.close(); fs.rmSync(tmp, {recursive: true, force: true}); });

describe('token vault', () => {
  it('round-trips with AES-256-GCM and detects tampering', () => {
    const blob = encrypt('secret-token');
    expect(blob).not.toContain('secret-token');
    expect(decrypt(blob)).toBe('secret-token');
    const parts = blob.split('.');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decrypt(parts.join('.'))).toThrow();
  });
  it('stores the master key with owner-only permissions', () => {
    encrypt('x');
    const st = fs.statSync(path.join(tmp, 'secrets', 'master.key'));
    expect(st.mode & 0o077).toBe(0);
  });
  it('never writes plaintext tokens to disk', () => {
    vault.save('youtube', {accessToken: 'ya29.PLAINTEXT', refreshToken: '1//REFRESH'}, {platform: 'youtube', accountId: 'UC1', accountName: 'Test Channel', scopes: ['youtube.upload'], connectedAt: new Date().toISOString()});
    const raw = fs.readFileSync(path.join(tmp, 'secrets', 'tokens.json'), 'utf8');
    expect(raw).not.toContain('PLAINTEXT');
    expect(raw).not.toContain('REFRESH');
    expect(vault.token('youtube')?.accessToken).toBe('ya29.PLAINTEXT');
  });
});

describe('OAuth state & confirmations', () => {
  it('accepts a state once, only for its platform', () => {
    const s = createOAuthState('youtube', '/#/connections');
    expect(() => consumeOAuthState(s.state, 'instagram')).toThrow();
    const s2 = createOAuthState('youtube');
    expect(consumeOAuthState(s2.state, 'youtube').verifier).toBe(s2.verifier);
    expect(() => consumeOAuthState(s2.state, 'youtube')).toThrow(); // replay
    expect(() => consumeOAuthState('forged', 'youtube')).toThrow();
    expect(() => consumeOAuthState(undefined, 'youtube')).toThrow();
  });
  it('only redirects back to this app after OAuth (no open redirect)', () => {
    expect(safeReturnTo('/#/connections')).toBe('/#/connections');
    expect(safeReturnTo('http://localhost:5173/#/connections')).toBe('http://localhost:5173/#/connections');
    expect(safeReturnTo('https://evil.example.com/')).toBe('/');
    expect(safeReturnTo('//evil.example.com')).toBe('/');
  });
  it('confirmation tokens are single-use and bound to one publish request', () => {
    const t = issueConfirmation('pub_a');
    expect(checkConfirmation('pub_b', t)).toBe(false);
    expect(checkConfirmation('pub_a', 'wrong-token-of-same-length!!')).toBe(false);
    expect(checkConfirmation('pub_a', t)).toBe(true);
    expect(checkConfirmation('pub_a', t)).toBe(false);
  });
  it('YouTube authorize URL uses PKCE, offline access and the exact redirect URI', async () => {
    const r = await app.inject({method: 'GET', url: '/api/connections/youtube/start', headers: {host: H.host}});
    expect(r.statusCode).toBe(302);
    const u = new URL(r.headers.location as string);
    expect(u.hostname).toBe('accounts.google.com');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('scope')).toContain('youtube.upload');
    expect(u.searchParams.get('redirect_uri')).toMatch(/\/api\/connections\/youtube\/callback$/);
    expect(u.searchParams.get('state')).toBeTruthy();
  });
  it('rejects callbacks with a forged state', async () => {
    const r = await app.inject({method: 'GET', url: '/api/connections/youtube/callback?code=abc&state=forged', headers: {host: H.host}});
    expect(r.statusCode).toBe(302);
    expect(r.headers.location).toMatch(/error=/);
  });
  it('explains what to configure when a platform has no credentials', async () => {
    const r = await app.inject({method: 'GET', url: '/api/connections/instagram/start', headers: {host: H.host}});
    expect(r.statusCode).toBe(412);
    expect(r.json().error).toMatch(/INSTAGRAM_APP_ID/);
  });
});

describe('API security', () => {
  it('requires the CSRF header on mutations', async () => {
    const r = await app.inject({method: 'POST', url: '/api/projects', headers: {host: H.host}, payload: {name: 'x'}});
    expect(r.statusCode).toBe(403);
  });
  it('rejects foreign Host headers (DNS rebinding)', async () => {
    const r = await app.inject({method: 'GET', url: '/api/projects', headers: {host: 'evil.example.com'}});
    expect(r.statusCode).toBe(403);
  });
  it('never exposes tokens through the connections API', async () => {
    const r = await app.inject({method: 'GET', url: '/api/connections', headers: {host: H.host}});
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain('PLAINTEXT');
    expect(r.body).not.toContain('REFRESH');
    expect(r.json().youtube.connected).toBe(true);
    expect(r.json().youtube.account.accountName).toBe('Test Channel');
  });
});

describe('publishing authorization', () => {
  let projectId = '';
  let exportFile = '';
  beforeAll(async () => {
    const r = await app.inject({method: 'POST', url: '/api/projects', headers: H, payload: {name: 'Pub test'}});
    projectId = r.json().id;
    exportFile = path.join(tmp, 'renders', 'fake.mp4');
    fs.mkdirSync(path.dirname(exportFile), {recursive: true});
    fs.writeFileSync(exportFile, 'not really a video');
    const p = projects.get(projectId)!;
    const cut = emptyCut('c', '9:16');
    p.cuts.push(cut);
    p.exports.push({id: 'exp1', cutId: cut.id, cutName: 'c', preset: 'Instagram Reels', createdAt: new Date().toISOString(), state: 'done', progress: 1, file: exportFile, width: 1080, height: 1920, duration: 10, size: 18});
    p.postDrafts.push({id: 'post1', platform: 'youtube-shorts', cutId: cut.id, title: 'T', description: 'D', caption: 'C', hashtags: [], thumbnailTime: 1, postingTimeSuggestion: '', postingTimeEvidence: '', privacy: 'private', provenance: {source: 'heuristic'}, updatedAt: new Date().toISOString()});
    projects.save(p);
  });

  it('refuses to publish to an account that is not connected and says what to connect', async () => {
    const r = await app.inject({method: 'POST', url: `/api/projects/${projectId}/publish/prepare`, headers: H, payload: {exportId: 'exp1', postDraftId: 'post1', platform: 'instagram'}});
    expect(r.statusCode).toBe(409);
    expect(r.json().needsConnection).toBe('instagram');
    expect(r.json().error).toMatch(/not connected/i);
  });

  it('prepare creates a pending request and uploads nothing', async () => {
    const r = await app.inject({method: 'POST', url: `/api/projects/${projectId}/publish/prepare`, headers: H, payload: {exportId: 'exp1', postDraftId: 'post1', platform: 'youtube'}});
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.publish.state).toBe('pending-confirmation');
    expect(body.confirmPhrase).toBe('PUBLISH');
    expect(body.preview.account).toBe('Test Channel');
    expect(projects.get(projectId)!.publishes[0].remoteId).toBeUndefined();

    // missing typed phrase
    const r1 = await app.inject({method: 'POST', url: `/api/projects/${projectId}/publish/${body.publish.id}/confirm`, headers: H, payload: {confirmToken: body.confirmToken, typed: 'yes'}});
    expect(r1.statusCode).toBe(400);
    // wrong token
    const r2 = await app.inject({method: 'POST', url: `/api/projects/${projectId}/publish/${body.publish.id}/confirm`, headers: H, payload: {confirmToken: 'forged', typed: 'PUBLISH'}});
    expect(r2.statusCode).toBe(403);
    // still pending, still nothing sent
    const p = projects.get(projectId)!;
    expect(p.publishes[0].state).toBe('pending-confirmation');
    expect(p.publishes[0].log.at(-1)!.msg).toMatch(/nothing has been sent/i);
  });

  it('cancel leaves a cancelled record, never published', async () => {
    const r = await app.inject({method: 'POST', url: `/api/projects/${projectId}/publish/prepare`, headers: H, payload: {exportId: 'exp1', postDraftId: 'post1', platform: 'youtube'}});
    const id = r.json().publish.id;
    await app.inject({method: 'POST', url: `/api/projects/${projectId}/publish/${id}/cancel`, headers: H, payload: {}});
    expect(projects.get(projectId)!.publishes.find((x) => x.id === id)!.state).toBe('cancelled');
  });

  it('rejects publishing landscape exports as Instagram Reels', async () => {
    vault.save('instagram', {accessToken: 'IGTOKEN', userId: '1'}, {platform: 'instagram', accountId: '1', accountName: '@me', scopes: [], connectedAt: new Date().toISOString()});
    const p = projects.get(projectId)!;
    p.exports[0].width = 1920; p.exports[0].height = 1080;
    projects.save(p);
    const r = await app.inject({method: 'POST', url: `/api/projects/${projectId}/publish/prepare`, headers: H, payload: {exportId: 'exp1', postDraftId: 'post1', platform: 'instagram'}});
    expect(r.statusCode).toBe(422);
  });
});

describe('project persistence', () => {
  it('merges a stale client save with server-side changes instead of clobbering them', async () => {
    const created = (await app.inject({method: 'POST', url: '/api/projects', headers: H, payload: {name: 'Merge'}})).json();
    // client loads revision 1 and adds a cut
    const client = structuredClone(created);
    client.cuts.push(emptyCut('client cut', '9:16'));
    // meanwhile the server adds an export (e.g. a render finished) → revision 2
    const server = projects.get(created.id)!;
    server.exports.push({id: 'e-server', cutId: 'x', cutName: 'x', preset: 'p', createdAt: new Date().toISOString(), state: 'done', progress: 1});
    server.cuts.push(emptyCut('server cut', '9:16'));
    server.revision = 2;
    projects.save(server);
    const r = await app.inject({method: 'PUT', url: `/api/projects/${created.id}`, headers: H, payload: client});
    const merged = r.json();
    expect(merged.revision).toBe(3);
    expect(merged.cuts.map((c: {name: string}) => c.name).sort()).toEqual(['client cut', 'server cut']);
    expect(merged.exports.map((e: {id: string}) => e.id)).toContain('e-server');
    // history keeps the previous revision for restore
    const hist = (await app.inject({method: 'GET', url: `/api/projects/${created.id}/history`, headers: {host: H.host}})).json();
    expect(hist.length).toBeGreaterThanOrEqual(1);
  });

  it('respects deletions the client made since its base revision', async () => {
    const created = (await app.inject({method: 'POST', url: '/api/projects', headers: H, payload: {name: 'Del'}})).json();
    const p = projects.get(created.id)!;
    const keep = emptyCut('keep', '9:16');
    const drop = emptyCut('drop', '9:16');
    p.cuts.push(keep, drop);
    p.revision = 2;
    projects.save(p);
    const client = structuredClone(projects.get(created.id)!);
    client.cuts = client.cuts.filter((c) => c.id !== drop.id);
    const s2 = projects.get(created.id)!; s2.revision = 3; projects.save(s2); // unrelated server bump
    const merged = (await app.inject({method: 'PUT', url: `/api/projects/${created.id}`, headers: H, payload: client})).json();
    expect(merged.cuts.map((c: {name: string}) => c.name)).toEqual(['keep']);
  });
});
