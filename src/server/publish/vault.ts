// Encrypted token storage (AES-256-GCM). Tokens never leave the server: API
// responses only ever include non-secret account metadata.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {config, dirs} from '../config';
import {readJson, writeJson} from '../store';

export type Platform = 'youtube' | 'instagram';

export interface StoredToken {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number; // epoch ms
  scope?: string;
  userId?: string;
}

export interface ConnectionInfo {
  platform: Platform;
  accountId: string;
  accountName: string;
  avatarUrl?: string;
  scopes: string[];
  connectedAt: string;
  expiresAt?: string;
}

let cachedKey: Buffer | null = null;

export function masterKey(): Buffer {
  if (cachedKey) return cachedKey;
  if (config.secretKeyHex) {
    if (!/^[0-9a-fA-F]{64}$/.test(config.secretKeyHex)) throw new Error('UVE_SECRET_KEY must be 64 hex characters (32 bytes).');
    return (cachedKey = Buffer.from(config.secretKeyHex, 'hex'));
  }
  const file = path.join(dirs.secrets, 'master.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), {mode: 0o600});
  return (cachedKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex'));
}

export function encrypt(plain: string, key = masterKey()): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join('.');
}

export function decrypt(blob: string, key = masterKey()): string {
  const [v, iv, tag, data] = blob.split('.');
  if (v !== 'v1') throw new Error('Unknown token format');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

const tokensFile = () => path.join(dirs.secrets, 'tokens.json');
const connFile = () => path.join(dirs.secrets, 'connections.json');

export const vault = {
  save(platform: Platform, token: StoredToken, info: ConnectionInfo) {
    const all = readJson<Record<string, string>>(tokensFile()) ?? {};
    all[platform] = encrypt(JSON.stringify(token));
    writeJson(tokensFile(), all);
    fs.chmodSync(tokensFile(), 0o600);
    const conns = readJson<Record<string, ConnectionInfo>>(connFile()) ?? {};
    conns[platform] = info;
    writeJson(connFile(), conns);
  },
  updateToken(platform: Platform, token: StoredToken) {
    const all = readJson<Record<string, string>>(tokensFile()) ?? {};
    all[platform] = encrypt(JSON.stringify(token));
    writeJson(tokensFile(), all);
  },
  token(platform: Platform): StoredToken | null {
    const blob = readJson<Record<string, string>>(tokensFile())?.[platform];
    if (!blob) return null;
    try { return JSON.parse(decrypt(blob)) as StoredToken; } catch { return null; }
  },
  connection: (platform: Platform) => readJson<Record<string, ConnectionInfo>>(connFile())?.[platform] ?? null,
  connections: () => readJson<Record<string, ConnectionInfo>>(connFile()) ?? {},
  remove(platform: Platform) {
    const all = readJson<Record<string, string>>(tokensFile()) ?? {};
    delete all[platform];
    writeJson(tokensFile(), all);
    const conns = readJson<Record<string, ConnectionInfo>>(connFile()) ?? {};
    delete conns[platform];
    writeJson(connFile(), conns);
  },
};

// ── OAuth state (CSRF) + PKCE ──────────────────────────────────────────────
const pending = new Map<string, {platform: Platform; verifier: string; created: number; returnTo: string}>();
const STATE_TTL = 10 * 60_000;

export function createOAuthState(platform: Platform, returnTo = '/'): {state: string; verifier: string; challenge: string} {
  for (const [k, v] of pending) if (Date.now() - v.created > STATE_TTL) pending.delete(k);
  const state = crypto.randomBytes(24).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  pending.set(state, {platform, verifier, created: Date.now(), returnTo: safeReturnTo(returnTo)});
  return {state, verifier, challenge};
}

/** Only same-app destinations: relative paths, localhost, or the configured public URL (no open redirects). */
export function safeReturnTo(returnTo: string): string {
  if (returnTo.startsWith('/') && !returnTo.startsWith('//')) return returnTo;
  try {
    const u = new URL(returnTo);
    const pub = new URL(config.publicBaseUrl);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && (['localhost', '127.0.0.1'].includes(u.hostname) || u.origin === pub.origin)) return u.toString();
  } catch { /* fall through */ }
  return '/';
}

export function consumeOAuthState(state: string | undefined, platform: Platform): {verifier: string; returnTo: string} {
  if (!state) throw Object.assign(new Error('Missing OAuth state.'), {statusCode: 400});
  const p = pending.get(state);
  pending.delete(state);
  if (!p || p.platform !== platform || Date.now() - p.created > STATE_TTL) throw Object.assign(new Error('OAuth state is invalid or expired. Start the connection again.'), {statusCode: 400});
  return {verifier: p.verifier, returnTo: p.returnTo};
}

// ── Publish confirmations ─────────────────────────────────────────────────
const confirmations = new Map<string, {hash: string; created: number}>();
export function issueConfirmation(publishId: string): string {
  const token = crypto.randomBytes(18).toString('base64url');
  confirmations.set(publishId, {hash: crypto.createHash('sha256').update(token).digest('hex'), created: Date.now()});
  return token;
}
export function checkConfirmation(publishId: string, token: string | undefined): boolean {
  const c = confirmations.get(publishId);
  if (!c || !token || Date.now() - c.created > STATE_TTL) return false;
  const ok = crypto.timingSafeEqual(Buffer.from(c.hash), Buffer.from(crypto.createHash('sha256').update(token).digest('hex')));
  if (ok) confirmations.delete(publishId);
  return ok;
}
