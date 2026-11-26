import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const env = process.env;

export const config = {
  port: Number(env.UVE_PORT ?? 4317),
  host: env.UVE_HOST ?? '127.0.0.1',
  dataDir: path.resolve(ROOT, env.UVE_DATA_DIR ?? 'data'),
  publicBaseUrl: (env.UVE_PUBLIC_BASE_URL ?? `http://localhost:${env.UVE_PORT ?? 4317}`).replace(/\/$/, ''),
  python: env.UVE_PYTHON ?? 'python3',
  workerScript: path.join(ROOT, 'worker', 'uve_worker.py'),
  fontsDir: path.join(ROOT, 'assets', 'fonts'),
  secretKeyHex: env.UVE_SECRET_KEY || '',
  anthropicKey: env.ANTHROPIC_API_KEY || '',
  claudeModel: env.UVE_CLAUDE_MODEL || 'claude-opus-5-5',
  whisperModel: env.UVE_WHISPER_MODEL || 'base.en',
  google: {clientId: env.GOOGLE_CLIENT_ID || '', clientSecret: env.GOOGLE_CLIENT_SECRET || '', apiKey: env.YOUTUBE_API_KEY || ''},
  instagram: {appId: env.INSTAGRAM_APP_ID || '', appSecret: env.INSTAGRAM_APP_SECRET || '', graphVersion: env.INSTAGRAM_GRAPH_VERSION || 'v23.0'},
  browserExecutable: env.UVE_BROWSER || findBrowser(),
  renderConcurrency: Number(env.UVE_RENDER_CONCURRENCY ?? Math.max(1, Math.min(4, os.cpus().length))),
  isProd: env.NODE_ENV === 'production',
};

function findBrowser(): string | undefined {
  // Remotion downloads its own headless shell when this is undefined; reuse a local one if present.
  const candidates = [
    '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell',
  ];
  try {
    const root = '/opt/pw-browsers';
    for (const d of fs.readdirSync(root)) if (d.startsWith('chromium_headless_shell')) candidates.push(path.join(root, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell'));
  } catch { /* not present */ }
  return candidates.find((c) => fs.existsSync(c));
}

export const dirs = {
  assets: path.join(config.dataDir, 'assets'),
  projects: path.join(config.dataDir, 'projects'),
  recipes: path.join(config.dataDir, 'recipes'),
  renders: path.join(config.dataDir, 'renders'),
  library: path.join(config.dataDir, 'library'),
  analytics: path.join(config.dataDir, 'analytics'),
  secrets: path.join(config.dataDir, 'secrets'),
  cache: path.join(config.dataDir, 'cache'),
};

for (const d of Object.values(dirs)) fs.mkdirSync(d, {recursive: true});
try { fs.chmodSync(dirs.secrets, 0o700); } catch { /* best effort */ }
