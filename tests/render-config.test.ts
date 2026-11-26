import {describe, expect, it} from 'vitest';
import {emptyCut, placeholderItem, textItem, videoItem} from '../src/shared/factory';
import {EXPORT_PRESETS, SAFE_ZONES, captionStyle, ASPECT_DIMENSIONS} from '../src/shared/presets';
import {preflight, checksBlocking} from '../src/shared/checks';
import {insertItem, mainVideoTrack, updateItem} from '../src/shared/timeline';
import {layoutFor} from '../src/remotion/Composition';
import type {Cut, RenderAsset} from '../src/shared/types';

const asset = (over: Partial<RenderAsset & {exists: boolean; peakDb: number | null; license?: string}> = {}) => ({id: 'a', url: '/a.mp4', width: 3840, height: 2160, duration: 60, hasAudio: true, kind: 'video' as const, exists: true, peakDb: -6, ...over});

function cut(aspect: '9:16' | '16:9' = '9:16', dur = 10): Cut {
  let c = emptyCut('c', aspect);
  c = insertItem(c, mainVideoTrack(c)!.id, videoItem({id: 'v', assetId: 'a', start: 0, duration: dur, in: 0}));
  return c;
}
const run = (c: Cut, preset = EXPORT_PRESETS['instagram-reels'], a = asset()) => preflight({cut: c, preset, assets: {a}, words: []});
const level = (checks: ReturnType<typeof run>, id: string) => checks.find((c) => c.id === id)?.level;

describe('export presets', () => {
  it('match platform delivery specs', () => {
    expect(EXPORT_PRESETS['instagram-reels']).toMatchObject({width: 1080, height: 1920, codec: 'h264', loudnessTarget: -14});
    expect(EXPORT_PRESETS['youtube-shorts']).toMatchObject({width: 1080, height: 1920, maxDuration: 180});
    expect(EXPORT_PRESETS.youtube).toMatchObject({width: 1920, height: 1080, aspect: '16:9'});
    for (const p of Object.values(EXPORT_PRESETS)) expect(p.truePeak).toBeLessThanOrEqual(-1);
  });
  it('aspect dimensions are even (H.264 4:2:0 requirement)', () => {
    for (const d of Object.values(ASPECT_DIMENSIONS)) { expect(d.width % 2).toBe(0); expect(d.height % 2).toBe(0); }
  });
  it('scales caption type down on landscape canvases', () => {
    expect(captionStyle('bold-pop', undefined, '16:9').fontSize).toBeLessThan(captionStyle('bold-pop', undefined, '9:16').fontSize);
  });
});

describe('preflight checks', () => {
  it('passes a clean vertical cut', () => {
    const checks = run(cut());
    expect(checksBlocking(checks)).toBe(false);
    expect(level(checks, 'aspect')).toBe('pass');
  });
  it('blocks aspect mismatches', () => {
    expect(level(run(cut('16:9')), 'aspect')).toBe('fail');
  });
  it('blocks missing media', () => {
    expect(level(run(cut(), undefined, asset({exists: false})), 'missing')).toBe('fail');
  });
  it('warns about upscaling soft sources', () => {
    expect(level(run(cut(), undefined, asset({width: 640, height: 360})), 'resolution')).toBe('warn');
  });
  it('enforces platform duration limits', () => {
    expect(level(run(cut('9:16', 200), EXPORT_PRESETS['youtube-shorts']), 'duration')).toBe('fail');
    expect(level(run(cut('9:16', 2)), 'duration')).toBe('fail');
  });
  it('flags clipping risk from clip gain, but not on limited voice-enhanced audio', () => {
    const c = updateItem(cut(), 'v', {enhanceVoice: false} as never);
    expect(level(run(c, undefined, asset({peakDb: -0.1})), 'clipping')).toBe('warn');
    const c2 = cut();
    expect(level(run(c2, undefined, asset({peakDb: -0.1, enhancedAudioUrl: '/v.m4a'})), 'clipping')).toBe('pass');
  });
  it('warns on unresolved placeholders and blocks ones set to render', () => {
    let c = cut();
    const v2 = c.tracks.find((t) => t.kind === 'overlay')!.id;
    c = insertItem(c, v2, placeholderItem({start: 1, duration: 2, description: 'b-roll'}));
    expect(level(run(c), 'placeholders')).toBe('warn');
    c = insertItem(c, v2, placeholderItem({start: 4, duration: 2, description: 'b-roll', includeInRender: true}));
    expect(level(run(c), 'placeholders')).toBe('fail');
  });
  it('detects titles outside the platform safe zone', () => {
    let c = cut();
    const t1 = c.tracks.find((t) => t.name.startsWith('T1'))!.id;
    c = insertItem(c, t1, textItem('title', 'Hello', {start: 0, duration: 2, position: {x: 0.5, y: 1 - SAFE_ZONES['instagram-reels'].bottom / 2}}));
    expect(level(run(c), 'safe-area')).toBe('warn');
  });
  it('requires attribution for licensed media', () => {
    expect(level(run(cut(), undefined, asset({license: 'CC-BY 3.0'})), 'license')).toBe('warn');
  });
});

describe('reframe layout (identical in preview and render)', () => {
  it('fills the canvas and clamps so no black edges appear', () => {
    const l = layoutFor(1920, 1080, 1080, 1920, 'cover', {x: 0.02, y: 0.5, zoom: 1});
    expect(l.left).toBeLessThanOrEqual(0);
    expect(l.left + l.width).toBeGreaterThanOrEqual(1080 - 1e-6);
    expect(l.height).toBeCloseTo(1920);
  });
  it('centres the focus point when there is room', () => {
    const l = layoutFor(1920, 1080, 1080, 1920, 'cover', {x: 0.5, y: 0.5, zoom: 1});
    expect(l.left + 0.5 * l.width).toBeCloseTo(540);
  });
  it('letterboxes in contain mode', () => {
    const l = layoutFor(1920, 1080, 1080, 1920, 'contain', {x: 0.5, y: 0.5, zoom: 1});
    expect(l.width).toBeCloseTo(1080);
    expect(l.top).toBeGreaterThan(0);
  });
});
