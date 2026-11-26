import fs from 'node:fs';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {Readable} from 'node:stream';
import {assetDir, assets, readJson} from '../store';
import {config, dirs} from '../config';
import {enqueue, emit, runWorker, type Job} from '../jobs';
import {uid} from '../../shared/timeline';
import type {Asset, AssetKind, AssetOrigin, RawAnalysis} from '../../shared/types';
import {buildBreakdown} from '../../shared/engine/breakdown';
import type {SoundLibrary} from '../../shared/engine/firstcut';

const VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'];
const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg'];
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const TEXT_EXT = ['.txt', '.md', '.srt', '.vtt'];

export function kindFromName(name: string): AssetKind {
  const ext = path.extname(name).toLowerCase();
  if (VIDEO_EXT.includes(ext)) return 'video';
  if (AUDIO_EXT.includes(ext)) return 'audio';
  if (IMAGE_EXT.includes(ext)) return 'image';
  if (TEXT_EXT.includes(ext)) return 'script';
  throw Object.assign(new Error(`Unsupported file type ${ext || '(none)'}`), {statusCode: 415});
}

export const mediaUrl = (id: string, file: string) => `/media/assets/${id}/${file}`;

export interface ImportOptions {
  origin: AssetOrigin;
  role?: 'footage' | 'reference' | 'audio' | 'brand' | 'script';
  license?: string;
  attribution?: string;
  sourceUrl?: string;
  tags?: string[];
  autoProcess?: boolean;
  id?: string;
}

function baseAsset(id: string, name: string, kind: AssetKind, file: string, opts: ImportOptions): Asset {
  return {
    id, kind, name: name.replace(/\.[^.]+$/, ''), originalName: name, file: path.relative(dirs.assets, path.join(assetDir(id), file)), url: mediaUrl(id, file),
    duration: 0, width: 0, height: 0, fps: 0, hasAudio: false, hasVideo: false, size: 0, createdAt: new Date().toISOString(),
    origin: opts.origin, license: opts.license, attribution: opts.attribution, sourceUrl: opts.sourceUrl,
    tags: [...(opts.tags ?? []), ...(opts.role ? [`role:${opts.role}`] : [])], analysis: {state: 'none'},
  };
}

/** Register a file already written to the asset folder, then process it. */
export async function registerFile(id: string, originalName: string, storedFile: string, opts: ImportOptions): Promise<Asset> {
  const kind = kindFromName(originalName);
  const a = baseAsset(id, originalName, kind, storedFile, opts);
  const full = path.join(assetDir(id), storedFile);
  a.size = fs.statSync(full).size;
  if (kind === 'script') {
    a.text = fs.readFileSync(full, 'utf8').slice(0, 200_000);
    a.analysis = {state: 'done'};
    assets.save(a);
    return a;
  }
  const meta = JSON.parse(await runWorker(['probe', full]));
  Object.assign(a, {duration: meta.duration, width: meta.width, height: meta.height, fps: meta.fps, hasAudio: meta.hasAudio, hasVideo: meta.hasVideo && !meta.isImage});
  if (meta.isImage) a.kind = 'image';
  assets.save(a);
  emit('asset', a);
  if (opts.autoProcess !== false) processAsset(a.id, opts.role ?? (opts.origin === 'reference' ? 'reference' : 'footage'));
  return a;
}

export async function importLocalFile(src: string, opts: ImportOptions): Promise<Asset> {
  const id = opts.id ?? uid('ast');
  const name = path.basename(src);
  const stored = `original${path.extname(name).toLowerCase()}`;
  fs.mkdirSync(assetDir(id), {recursive: true});
  fs.copyFileSync(src, path.join(assetDir(id), stored));
  return registerFile(id, name, stored, opts);
}

export async function importStream(stream: NodeJS.ReadableStream, filename: string, opts: ImportOptions): Promise<Asset> {
  kindFromName(filename); // validate before writing
  const id = uid('ast');
  const stored = `original${path.extname(filename).toLowerCase()}`;
  fs.mkdirSync(assetDir(id), {recursive: true});
  await pipeline(stream, fs.createWriteStream(path.join(assetDir(id), stored)));
  return registerFile(id, filename, stored, opts);
}

/** Prepare (proxy/thumbs/waveform) → analyze (+transcribe, OCR for references) → voice enhance. */
export function processAsset(id: string, role: string): Job {
  const a = assets.get(id)!;
  return enqueue('process', `Process ${a.name}`, async (ctx) => {
    const full = path.join(dirs.assets, a.file);
    const dir = assetDir(id);
    if (a.kind === 'video' || a.kind === 'image' || a.kind === 'audio') {
      await runWorker(['prepare', full, '--out', path.join(dir, 'prep')], (p, s) => ctx.progress(p * 0.3, s));
      const prep = readJson<{proxy?: string; thumbnail?: string; filmstrip?: {file: string; frames: number; interval: number; tileWidth: number; tileHeight: number; columns: number}; waveform?: number[]}>(path.join(dir, 'prep', 'prepare.json'));
      assets.update(id, (x) => {
        if (prep?.proxy) x.proxyUrl = mediaUrl(id, 'prep/proxy.mp4');
        if (prep?.thumbnail) x.thumbnailUrl = mediaUrl(id, 'prep/thumb.jpg');
        if (prep?.filmstrip) x.filmstrip = {url: mediaUrl(id, `prep/${prep.filmstrip.file}`), frames: prep.filmstrip.frames, interval: prep.filmstrip.interval, tileWidth: prep.filmstrip.tileWidth, tileHeight: prep.filmstrip.tileHeight, columns: prep.filmstrip.columns};
        if (prep?.waveform) x.waveform = prep.waveform;
      });
      emit('asset', assets.get(id));
    }
    if (a.kind === 'video' || a.kind === 'audio') {
      assets.update(id, {analysis: {state: 'running', updatedAt: new Date().toISOString()}});
      emit('asset', assets.get(id));
      const args = ['analyze', full, '--out', path.join(dir, 'analysis'), '--asset-id', id];
      if (a.hasAudio) args.push('--transcribe');
      if (role === 'reference' && a.kind === 'video') args.push('--ocr');
      try {
        await runWorker(args, (p, s) => ctx.progress(0.3 + p * 0.6, s));
        const raw = assets.analysis(id)!;
        // rewrite shot thumbnail paths into URLs
        for (const s of raw.shots as (RawAnalysis['shots'][number] & {thumb?: string})[]) s.thumbUrl = s.thumb ? mediaUrl(id, `analysis/${s.thumb}`) : '';
        assets.saveAnalysis(id, raw);
        assets.update(id, {analysis: {state: 'done', updatedAt: new Date().toISOString(), transcript: !!raw.transcript?.words.length}});
        if (role === 'reference') {
          ctx.progress(0.92, 'interpreting');
          assets.saveBreakdown(id, buildBreakdown(raw, a.name));
        }
      } catch (e) {
        assets.update(id, {analysis: {state: 'error', error: (e as Error).message, updatedAt: new Date().toISOString()}});
        emit('asset', assets.get(id));
        throw e;
      }
      if (a.hasAudio && role === 'footage') {
        ctx.progress(0.94, 'voice enhancement');
        try {
          await runWorker(['enhance', full, '--out', path.join(dir, 'voice.m4a')]);
          assets.update(id, {enhancedAudioUrl: mediaUrl(id, 'voice.m4a')});
        } catch (e) { console.warn('enhance failed', e); }
      }
    }
    emit('asset', assets.get(id));
    return {assetId: id};
  }, {lane: 'media', ref: {assetId: id}});
}

async function prepareOnly(id: string) {
  const a = assets.get(id)!;
  await runWorker(['prepare', path.join(dirs.assets, a.file), '--out', path.join(assetDir(id), 'prep')]);
  const prep = readJson<{waveform?: number[]}>(path.join(assetDir(id), 'prep', 'prepare.json'));
  if (prep?.waveform) assets.update(id, {waveform: prep.waveform, analysis: {state: 'done'}});
}

export function rebuildBreakdown(id: string) {
  const raw = assets.analysis(id);
  const a = assets.get(id);
  if (!raw || !a) return null;
  const b = buildBreakdown(raw, a.name);
  assets.saveBreakdown(id, b);
  return b;
}

// ── URL ingestion — official endpoints only, never scraping ────────────────

export interface UrlInfo {
  kind: 'direct-media' | 'youtube' | 'instagram' | 'tiktok' | 'unsupported';
  title?: string;
  author?: string;
  thumbnail?: string;
  stats?: Record<string, number>;
  publishedAt?: string;
  note: string;
}

export async function inspectUrl(raw: string): Promise<UrlInfo> {
  let u: URL;
  try { u = new URL(raw); } catch { throw Object.assign(new Error('That is not a valid URL'), {statusCode: 400}); }
  if (!/^https?:$/.test(u.protocol)) throw Object.assign(new Error('Only http(s) URLs are supported'), {statusCode: 400});
  const host = u.hostname.replace(/^www\.|^m\./, '');
  if (host === 'youtube.com' || host === 'youtu.be') {
    const info: UrlInfo = {kind: 'youtube', note: 'YouTube does not allow downloading videos through its API. Metadata comes from official endpoints; to analyze frames and audio, upload a file you own or have permission to use.'};
    try {
      const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(raw)}`, {signal: AbortSignal.timeout(8000)});
      if (r.ok) { const j = await r.json() as {title: string; author_name: string; thumbnail_url: string}; Object.assign(info, {title: j.title, author: j.author_name, thumbnail: j.thumbnail_url}); }
    } catch { /* network policy may block; metadata optional */ }
    const vid = host === 'youtu.be' ? u.pathname.slice(1) : (u.searchParams.get('v') ?? u.pathname.split('/').filter(Boolean).pop());
    if (config.google.apiKey && vid) {
      try {
        const r = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics,contentDetails&id=${encodeURIComponent(vid)}&key=${config.google.apiKey}`, {signal: AbortSignal.timeout(8000)});
        const j = await r.json() as {items?: {snippet: {publishedAt: string; title: string; channelTitle: string}; statistics: Record<string, string>}[]};
        const it = j.items?.[0];
        if (it) {
          info.title ??= it.snippet.title;
          info.author ??= it.snippet.channelTitle;
          info.publishedAt = it.snippet.publishedAt;
          info.stats = Object.fromEntries(Object.entries(it.statistics).map(([k, v]) => [k, Number(v)]));
        }
      } catch { /* optional */ }
    }
    return info;
  }
  if (host.endsWith('instagram.com')) return {kind: 'instagram', note: 'Instagram content can only be read through the Graph API for accounts you manage. Save the link as a reference and upload a file you have rights to for analysis.'};
  if (host.endsWith('tiktok.com')) {
    const info: UrlInfo = {kind: 'tiktok', note: 'Metadata via TikTok oEmbed only; upload a file you have rights to for frame analysis.'};
    try {
      const r = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(raw)}`, {signal: AbortSignal.timeout(8000)});
      if (r.ok) { const j = await r.json() as {title: string; author_name: string; thumbnail_url: string}; Object.assign(info, {title: j.title, author: j.author_name, thumbnail: j.thumbnail_url}); }
    } catch { /* optional */ }
    return info;
  }
  const ext = path.extname(u.pathname).toLowerCase();
  if ([...VIDEO_EXT, ...AUDIO_EXT, ...IMAGE_EXT].includes(ext)) return {kind: 'direct-media', title: path.basename(u.pathname), note: 'Direct media file — it will be downloaded for analysis after you confirm you have the rights to use it.'};
  try {
    const head = await fetch(raw, {method: 'HEAD', signal: AbortSignal.timeout(8000)});
    const ct = head.headers.get('content-type') ?? '';
    if (/^(video|audio|image)\//.test(ct)) return {kind: 'direct-media', title: path.basename(u.pathname) || 'media', note: 'Direct media file.'};
  } catch { /* fallthrough */ }
  return {kind: 'unsupported', note: 'This page is not a direct media file or a supported platform link. Upload the file instead.'};
}

const MAX_DOWNLOAD = 4 * 1024 ** 3;

export async function importUrl(url: string, opts: ImportOptions & {rightsConfirmed: boolean}): Promise<{asset?: Asset; info: UrlInfo; stub?: Asset}> {
  const info = await inspectUrl(url);
  if (info.kind === 'direct-media') {
    if (!opts.rightsConfirmed) throw Object.assign(new Error('Confirm you own this media or have permission to use it.'), {statusCode: 400});
    const r = await fetch(url, {signal: AbortSignal.timeout(10 * 60_000)});
    if (!r.ok || !r.body) throw Object.assign(new Error(`Download failed: HTTP ${r.status}`), {statusCode: 502});
    const len = Number(r.headers.get('content-length') ?? 0);
    if (len > MAX_DOWNLOAD) throw Object.assign(new Error('File is larger than 4 GB'), {statusCode: 413});
    let name = path.basename(new URL(url).pathname) || 'download';
    if (!path.extname(name)) {
      const ct = r.headers.get('content-type') ?? '';
      name += ct.includes('mp4') ? '.mp4' : ct.includes('webm') ? '.webm' : ct.includes('quicktime') ? '.mov' : ct.includes('mpeg') ? '.mp3' : ct.includes('png') ? '.png' : '.jpg';
    }
    const asset = await importStream(Readable.fromWeb(r.body as import('node:stream/web').ReadableStream), name, {...opts, sourceUrl: url});
    return {asset, info};
  }
  if (info.kind === 'unsupported') throw Object.assign(new Error(info.note), {statusCode: 422});
  // Platform link → a reference stub carrying official metadata. Analysis needs a file you have rights to.
  const id = uid('ast');
  fs.mkdirSync(assetDir(id), {recursive: true});
  const stub: Asset = {
    ...baseAsset(id, info.title ?? url, 'video', '', {...opts, sourceUrl: url}),
    file: '', url: '', name: info.title ?? `${info.kind} reference`, thumbnailUrl: info.thumbnail,
    tags: [...(opts.tags ?? []), 'url-reference', `platform:${info.kind}`, ...(info.author ? [`author:${info.author}`] : [])],
    analysis: {state: 'none'},
  };
  (stub as Asset & {urlInfo?: UrlInfo}).urlInfo = info;
  assets.save(stub);
  emit('asset', stub);
  return {info, stub};
}

/** Attach a file to a URL-reference stub (keeps metadata & source link). */
export async function attachToStub(id: string, stream: NodeJS.ReadableStream, filename: string): Promise<Asset> {
  const stub = assets.get(id);
  if (!stub) throw Object.assign(new Error('Not found'), {statusCode: 404});
  const stored = `original${path.extname(filename).toLowerCase()}`;
  await pipeline(stream, fs.createWriteStream(path.join(assetDir(id), stored)));
  const a = await registerFile(id, filename, stored, {origin: stub.origin, role: 'reference', sourceUrl: stub.sourceUrl, tags: stub.tags.filter((t) => !t.startsWith('role:')), autoProcess: true});
  return assets.update(id, {name: stub.name, thumbnailUrl: a.thumbnailUrl ?? stub.thumbnailUrl}) ?? a;
}

// ── Generated sound library (original, royalty-free) ───────────────────────

const LIB_FILE = path.join(dirs.library, 'sounds.json');
const MOODS = {'calm-pulse': 96, 'warm-lofi': 84, driving: 124, tension: 100} as const;
const SFX = ['whoosh', 'pop', 'tick', 'riser', 'hit'] as const;

export function soundLibrary(): SoundLibrary {
  return readJson<SoundLibrary>(LIB_FILE) ?? {music: {}, sfx: {}};
}

export async function ensureSoundLibrary(): Promise<SoundLibrary> {
  const lib = soundLibrary();
  const license = 'Original audio generated by Ultimate Video Editor — royalty-free, no attribution required';
  let changed = false;
  for (const kind of SFX) {
    if (lib.sfx[kind] && assets.get(lib.sfx[kind]!)) continue;
    const id = `snd_${kind}`;
    fs.mkdirSync(assetDir(id), {recursive: true});
    await runWorker(['synth', kind, '--out', path.join(assetDir(id), 'original.m4a')]);
    const a = await registerFile(id, `SFX · ${kind}.m4a`, 'original.m4a', {origin: 'generated', license, tags: ['library', 'sfx'], autoProcess: false, id});
    assets.update(id, {name: `SFX · ${kind}`});
    await prepareOnly(id);
    lib.sfx[kind] = a.id;
    changed = true;
  }
  for (const [mood, bpm] of Object.entries(MOODS) as [keyof typeof MOODS, number][]) {
    const cur = lib.music[mood];
    if (cur && assets.get(cur.assetId)) continue;
    const id = `snd_music_${mood.replace(/-/g, '_')}`;
    fs.mkdirSync(assetDir(id), {recursive: true});
    await runWorker(['synth', 'music', '--mood', mood, '--bpm', String(bpm), '--duration', '96', '--out', path.join(assetDir(id), 'original.m4a')]);
    const a = await registerFile(id, `Music · ${mood}.m4a`, 'original.m4a', {origin: 'generated', license, tags: ['library', 'music', `mood:${mood}`, `bpm:${bpm}`], autoProcess: false, id});
    assets.update(id, {name: `Music bed · ${mood} · ${bpm} BPM`});
    await prepareOnly(id);
    lib.music[mood] = {assetId: a.id, duration: a.duration, bpm};
    changed = true;
  }
  if (changed) fs.writeFileSync(LIB_FILE, JSON.stringify(lib, null, 1));
  return lib;
}
