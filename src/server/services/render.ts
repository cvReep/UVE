import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {bundle} from '@remotion/bundler';
import {renderMedia, renderStill, selectComposition} from '@remotion/renderer';
import {config, dirs, ROOT} from '../config';
import {assets as assetStore} from '../store';
import type {Asset, Cut, ExportRecord, RenderAsset, RenderInput, Transcript} from '../../shared/types';
import {deriveWords} from '../../shared/captions';
import {EXPORT_PRESETS, type ExportPreset} from '../../shared/presets';
import {cutDuration} from '../../shared/timeline';

const exec = promisify(execFile);
let bundlePromise: Promise<string> | null = null;
let bundleStamp = 0;

function sourceStamp(): number {
  let latest = 0;
  const walk = (d: string) => {
    for (const f of fs.readdirSync(d, {withFileTypes: true})) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p); else latest = Math.max(latest, fs.statSync(p).mtimeMs);
    }
  };
  walk(path.join(ROOT, 'src', 'remotion'));
  walk(path.join(ROOT, 'src', 'shared'));
  return latest;
}

export async function getBundle(): Promise<string> {
  const stamp = sourceStamp();
  if (!bundlePromise || stamp > bundleStamp) {
    bundleStamp = stamp;
    bundlePromise = bundle({entryPoint: path.join(ROOT, 'src', 'remotion', 'index.tsx'), outDir: path.join(dirs.cache, 'remotion-bundle')})
      .catch((e) => { bundlePromise = null; throw e; });
  }
  return bundlePromise;
}

const origin = () => `http://127.0.0.1:${config.port}`;

export function renderAssets(ids: Iterable<string>, mode: 'render' | 'preview'): Record<string, RenderAsset> {
  const out: Record<string, RenderAsset> = {};
  for (const id of ids) {
    const a = assetStore.get(id);
    if (!a) continue;
    out[id] = toRenderAsset(a, mode);
  }
  return out;
}

export function toRenderAsset(a: Asset, mode: 'render' | 'preview'): RenderAsset {
  const base = mode === 'render' ? origin() : '';
  const url = mode === 'preview' && a.proxyUrl ? a.proxyUrl : a.url;
  return {
    id: a.id, url: base + url, width: a.width, height: a.height, duration: a.duration, hasAudio: a.hasAudio, kind: a.kind,
    enhancedAudioUrl: a.enhancedAudioUrl ? base + a.enhancedAudioUrl : undefined,
  };
}

export function transcriptsFor(cut: Cut): Record<string, Transcript | null> {
  const ids = new Set<string>();
  for (const t of cut.tracks) for (const it of t.items) if (it.type === 'video') ids.add(it.assetId);
  const out: Record<string, Transcript | null> = {};
  for (const id of ids) out[id] = assetStore.analysis(id)?.transcript ?? null;
  return out;
}

export function buildRenderInput(cut: Cut, mode: 'render' | 'preview'): RenderInput {
  const ids = new Set<string>();
  for (const t of cut.tracks) for (const it of t.items) if ('assetId' in it) ids.add(it.assetId);
  return {
    cut,
    assets: renderAssets(ids, mode),
    words: deriveWords(cut, transcriptsFor(cut)),
    fontBaseUrl: (mode === 'render' ? origin() : '') + '/fonts',
    showPlaceholders: false,
    safeZones: null,
  };
}

export function presetFor(id: string, cut: Cut, custom?: Partial<ExportPreset>): ExportPreset {
  const p = {...(EXPORT_PRESETS[id] ?? EXPORT_PRESETS['instagram-reels']), ...(custom ?? {})};
  if (!p.width || !p.height) { p.width = cut.settings.width; p.height = cut.settings.height; p.aspect = cut.settings.aspect; }
  if (!p.fps) p.fps = cut.settings.fps;
  return p;
}

interface Measured {input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string}

async function loudnessMaster(src: string, dst: string, preset: ExportPreset): Promise<void> {
  const target = `I=${preset.loudnessTarget}:TP=${preset.truePeak}:LRA=11`;
  const probe = await exec('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', src]);
  if (!probe.stdout.trim()) { fs.copyFileSync(src, dst); return; }
  const pass1 = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', src, '-vn', '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-'], {maxBuffer: 1 << 24});
  const json = pass1.stderr.slice(pass1.stderr.lastIndexOf('{'), pass1.stderr.lastIndexOf('}') + 1);
  const m = JSON.parse(json) as Measured;
  if (!Number.isFinite(Number(m.input_i)) || Number(m.input_i) < -70) { fs.copyFileSync(src, dst); return; }
  const filter = `loudnorm=${target}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`;
  await exec('ffmpeg', ['-y', '-v', 'error', '-i', src, '-c:v', 'copy', '-af', filter, '-c:a', 'aac', '-b:a', preset.audioBitrate, '-ar', '48000', '-movflags', '+faststart', dst], {maxBuffer: 1 << 24});
}

export async function measure(file: string): Promise<{width: number; height: number; duration: number; size: number; lufs: number | null; truePeak: number | null; vcodec: string}> {
  const p = await exec('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(p.stdout) as {format: {duration: string; size: string}; streams: {codec_type: string; width?: number; height?: number; codec_name: string}[]};
  const v = j.streams.find((s) => s.codec_type === 'video');
  let lufs: number | null = null;
  let tp: number | null = null;
  if (j.streams.some((s) => s.codec_type === 'audio')) {
    const r = await exec('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], {maxBuffer: 1 << 26});
    const summ = r.stderr.slice(r.stderr.lastIndexOf('Summary:'));
    lufs = Number(summ.match(/I:\s+(-?[\d.]+) LUFS/)?.[1] ?? NaN);
    tp = Number(summ.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1] ?? NaN);
    if (!Number.isFinite(lufs)) lufs = null;
    if (!Number.isFinite(tp)) tp = null;
  }
  return {width: v?.width ?? 0, height: v?.height ?? 0, duration: Number(j.format.duration), size: Number(j.format.size), lufs, truePeak: tp, vcodec: v?.codec_name ?? ''};
}

export async function renderCut(projectId: string, cut: Cut, preset: ExportPreset, rec: ExportRecord, onProgress: (p: number, stage: string) => void): Promise<ExportRecord> {
  const serveUrl = await getBundle();
  onProgress(0.03, 'preparing');
  const inputProps = buildRenderInput(cut, 'render') as unknown as Record<string, unknown>;
  const composition = await selectComposition({serveUrl, id: 'UVE', inputProps, browserExecutable: config.browserExecutable});
  const outDir = path.join(dirs.renders, projectId);
  fs.mkdirSync(outDir, {recursive: true});
  const raw = path.join(outDir, `${rec.id}.raw.${preset.codec === 'prores' ? 'mov' : preset.codec === 'vp9' ? 'webm' : 'mp4'}`);
  const final = raw.replace('.raw', '');
  const scale = preset.width / cut.settings.width;
  await renderMedia({
    composition, serveUrl, inputProps, codec: preset.codec, outputLocation: raw, browserExecutable: config.browserExecutable,
    concurrency: config.renderConcurrency, scale, crf: preset.codec === 'h264' || preset.codec === 'h265' || preset.codec === 'vp9' ? preset.crf : undefined,
    pixelFormat: preset.codec === 'prores' ? undefined : 'yuv420p', audioBitrate: preset.audioBitrate as `${number}k`, x264Preset: preset.codec === 'h264' ? 'medium' : undefined,
    chromiumOptions: {gl: 'swangle'}, logLevel: 'error',
    onProgress: ({progress}) => onProgress(0.05 + progress * 0.8, 'rendering frames'),
  });
  onProgress(0.88, `mastering audio to ${preset.loudnessTarget} LUFS`);
  await loudnessMaster(raw, final, preset);
  fs.rmSync(raw, {force: true});
  onProgress(0.96, 'verifying');
  const m = await measure(final);
  const rel = path.relative(dirs.renders, final).split(path.sep).join('/');
  return {...rec, state: 'done', progress: 1, file: final, url: `/media/renders/${rel}`, width: m.width, height: m.height, duration: m.duration, size: m.size, lufs: m.lufs, truePeak: m.truePeak};
}

/** A thumbnail rendered by the same composition (with titles) at a chosen time. */
export async function renderThumbnail(projectId: string, cut: Cut, time: number, name: string): Promise<string> {
  const serveUrl = await getBundle();
  const inputProps = buildRenderInput(cut, 'render') as unknown as Record<string, unknown>;
  const composition = await selectComposition({serveUrl, id: 'UVE', inputProps, browserExecutable: config.browserExecutable});
  const outDir = path.join(dirs.renders, projectId);
  fs.mkdirSync(outDir, {recursive: true});
  const file = path.join(outDir, `${name}.jpg`);
  const frame = Math.max(0, Math.min(composition.durationInFrames - 1, Math.round(time * cut.settings.fps)));
  await renderStill({composition, serveUrl, inputProps, output: file, frame, imageFormat: 'jpeg', jpegQuality: 90, browserExecutable: config.browserExecutable, chromiumOptions: {gl: 'swangle'}});
  return `/media/renders/${projectId}/${name}.jpg`;
}

export const exportDuration = (cut: Cut) => cutDuration(cut, false);
