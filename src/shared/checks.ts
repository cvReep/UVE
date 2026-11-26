// Pre-export checks. Pure function: the server runs it with file-existence info,
// the UI shows the result before you render.
import {groupWords} from './captions';
import {SAFE_ZONES, type ExportPreset} from './presets';
import type {Cut, Platform, RenderAsset, TimelineWord} from './types';
import {cutDuration, mainVideoTrack, trackGaps, itemEnd} from './timeline';

export type CheckLevel = 'pass' | 'warn' | 'fail';
export interface PreflightCheck {id: string; level: CheckLevel; title: string; detail: string; at?: number}

export interface PreflightInput {
  cut: Cut;
  preset: ExportPreset;
  assets: Record<string, RenderAsset & {exists: boolean; peakDb?: number | null; license?: string}>;
  words: TimelineWord[];
}

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function preflight({cut, preset, assets, words}: PreflightInput): PreflightCheck[] {
  const checks: PreflightCheck[] = [];
  const W = preset.width || cut.settings.width;
  const H = preset.height || cut.settings.height;
  const duration = cutDuration(cut, false);

  // 1. Aspect ratio
  const cutRatio = cut.settings.width / cut.settings.height;
  const presetRatio = W / H;
  if (Math.abs(cutRatio - presetRatio) > 0.01) {
    checks.push({id: 'aspect', level: 'fail', title: 'Aspect ratio mismatch', detail: `Cut is ${cut.settings.aspect} (${cut.settings.width}×${cut.settings.height}) but ${preset.label} needs ${preset.aspect}. Switch the cut's aspect ratio (reframing keeps subjects in shot) or choose another preset.`});
  } else {
    checks.push({id: 'aspect', level: 'pass', title: 'Aspect ratio', detail: `${preset.aspect} at ${W}×${H}.`});
  }

  // 2. Resolution / upscaling
  const allItems = cut.tracks.filter((t) => !t.hidden).flatMap((t) => t.items);
  const soft: string[] = [];
  for (const it of allItems) {
    if (it.type !== 'video' && it.type !== 'image') continue;
    const a = assets[it.assetId];
    if (!a || !a.width) continue;
    const zoom = Math.max(...(it.framing.length ? it.framing.map((k) => k.value.zoom) : [1]));
    const cover = Math.max(W / a.width, H / a.height);
    const scale = (it.fit === 'cover' ? cover : Math.min(W / a.width, H / a.height)) * zoom;
    if (scale > 1.6) soft.push(`${fmt(it.start)} (${scale.toFixed(1)}× upscale of ${a.width}×${a.height})`);
  }
  checks.push(soft.length
    ? {id: 'resolution', level: 'warn', title: 'Some shots are upscaled', detail: `These shots will look softer: ${soft.slice(0, 4).join(', ')}${soft.length > 4 ? '…' : ''}. Consider less zoom, "fit with blur" framing, or higher-resolution source.`}
    : {id: 'resolution', level: 'pass', title: 'Resolution', detail: 'No shot is upscaled beyond 1.6×.'});

  // 3. Missing media
  const missing = new Set<string>();
  for (const it of allItems) if ('assetId' in it && (!assets[it.assetId] || !assets[it.assetId].exists)) missing.add(it.assetId);
  checks.push(missing.size
    ? {id: 'missing', level: 'fail', title: 'Missing media', detail: `${missing.size} referenced file(s) are missing. Re-import or remove the affected clips.`}
    : {id: 'missing', level: 'pass', title: 'Media', detail: 'All referenced media is present.'});

  // 4. Placeholders
  const placeholders = allItems.filter((i) => i.type === 'placeholder');
  if (placeholders.length) {
    const included = placeholders.filter((p) => p.type === 'placeholder' && p.includeInRender).length;
    checks.push({id: 'placeholders', level: included ? 'fail' : 'warn', title: `${placeholders.length} placeholder(s) unresolved`,
      detail: included
        ? `${included} placeholder card(s) are set to render and would appear in the export. Replace them with real media or exclude them.`
        : 'Suggested B-roll slots are not filled. They are excluded from the render; drop your own footage onto them to use the suggestion.',
      at: placeholders[0].start});
  }

  // 5. Black gaps on the main track
  const main = mainVideoTrack(cut);
  if (main) {
    const gaps = trackGaps(main, duration).filter((g) => g.end - g.start > 0.05);
    const covered = (g: {start: number; end: number}) => cut.tracks.some((t) => t.kind === 'overlay' && !t.hidden && t.items.some((i) => i.type !== 'placeholder' && i.start <= g.start && itemEnd(i) >= g.end));
    const black = gaps.filter((g) => !covered(g));
    checks.push(black.length
      ? {id: 'gaps', level: 'warn', title: 'Gaps on the main track', detail: `${black.length} gap(s) will show the background colour, first at ${fmt(black[0].start)}. Close them (ripple) or fill them.`, at: black[0].start}
      : {id: 'gaps', level: 'pass', title: 'Continuity', detail: 'No unintended gaps on the main track.'});
  }

  // 6. Duration limits
  if (preset.maxDuration && duration > preset.maxDuration) checks.push({id: 'duration', level: 'fail', title: 'Too long for this preset', detail: `${duration.toFixed(1)} s exceeds ${preset.label}'s ${preset.maxDuration} s limit.`});
  else if (preset.minDuration && duration < preset.minDuration) checks.push({id: 'duration', level: 'fail', title: 'Too short', detail: `${preset.label} needs at least ${preset.minDuration} s.`});
  else if (duration <= 0) checks.push({id: 'duration', level: 'fail', title: 'Empty timeline', detail: 'Nothing to export yet.'});
  else checks.push({id: 'duration', level: 'pass', title: 'Duration', detail: `${duration.toFixed(1)} s${preset.maxDuration ? ` (limit ${preset.maxDuration} s)` : ''}.`});

  // 7. Audio clipping risk (source peak + clip gain)
  const hot: string[] = [];
  for (const it of allItems) {
    if ((it.type !== 'video' && it.type !== 'audio') || ('muted' in it && it.muted)) continue;
    let peak = assets[it.assetId]?.peakDb;
    if (peak == null) continue;
    // Voice-enhanced audio passes through a limiter at −1 dBFS.
    if (it.type === 'video' && it.enhanceVoice && assets[it.assetId]?.enhancedAudioUrl) peak = Math.min(peak, -1);
    if (peak + it.volumeDb > -0.3) hot.push(`${fmt(it.start)} (${(peak + it.volumeDb).toFixed(1)} dBFS)`);
  }
  checks.push(hot.length
    ? {id: 'clipping', level: 'warn', title: 'Clipping risk', detail: `Clip gain pushes peaks near 0 dBFS at ${hot.slice(0, 3).join(', ')}. The export limiter catches true peaks at ${preset.truePeak} dBTP, but lowering gain sounds cleaner.`}
    : {id: 'clipping', level: 'pass', title: 'Audio levels', detail: `No clip pushes peaks to 0 dBFS. Master is normalized to ${preset.loudnessTarget} LUFS / ${preset.truePeak} dBTP on export.`});

  // 8. Caption & text safe areas
  const platform: Platform | undefined = preset.platform;
  if (platform) {
    const z = SAFE_ZONES[platform];
    const issues: string[] = [];
    if (cut.captions.enabled && words.length) {
      const groups = groupWords(words, cut.captions.style);
      const lines = Math.ceil(Math.max(...groups.map((g) => g.words.map((w) => w.text).join(' ').length), 1) / Math.max(8, cut.captions.style.maxChars));
      const blockH = (cut.captions.style.fontSize * W * 1.25 * lines) / H;
      const top = cut.captions.style.y - blockH / 2;
      const bottom = cut.captions.style.y + blockH / 2;
      if (bottom > 1 - z.bottom) issues.push(`captions reach ${(bottom * 100).toFixed(0)}% of the height (UI starts at ${((1 - z.bottom) * 100).toFixed(0)}%)`);
      if (top < z.top) issues.push('captions sit under the top UI');
    }
    for (const t of cut.tracks) {
      if (t.hidden || t.kind !== 'text') continue;
      for (const it of t.items) {
        if (it.type !== 'text') continue;
        const {x, y} = it.position;
        if (y > 1 - z.bottom || y < z.top * 0.8) issues.push(`"${it.text.slice(0, 24)}" at ${fmt(it.start)} is vertically outside the safe zone`);
        else if (it.style.align === 'left' && x < z.left * 0.8) issues.push(`"${it.text.slice(0, 24)}" hugs the left edge`);
      }
    }
    checks.push(issues.length
      ? {id: 'safe-area', level: 'warn', title: 'Safe area', detail: `${z.label}: ${issues.slice(0, 3).join('; ')}. ${z.note}`}
      : {id: 'safe-area', level: 'pass', title: 'Safe area', detail: `Captions and titles clear the ${z.label} interface (approximate zones).`});
  }

  // 9. Licensing reminder
  const licensed = [...new Set(allItems.filter((i) => 'assetId' in i).map((i) => assets[(i as {assetId: string}).assetId]?.license).filter(Boolean))];
  if (licensed.length) checks.push({id: 'license', level: 'warn', title: 'Attribution required', detail: `This cut uses media licensed as: ${licensed.join('; ')}. Include the attribution in your post description.`});

  return checks;
}

export const checksBlocking = (checks: PreflightCheck[]) => checks.some((c) => c.level === 'fail');
