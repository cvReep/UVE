// Engine tests run on REAL analysis output of the CC-BY sample media
// (tests/fixtures), so they exercise actual shots, faces and transcripts.
import fs from 'node:fs';
import {describe, expect, it} from 'vitest';
import {buildBreakdown} from '../src/shared/engine/breakdown';
import {presetRecipes, recipeFromBreakdown} from '../src/shared/engine/recipe';
import {generateCuts, hookVariants, reframeCut, regenerateRange} from '../src/shared/engine/firstcut';
import {bestTakes, buildUnits, similarity, stabilizeFaceTracks} from '../src/shared/engine/units';
import {DEFAULT_BRIEF} from '../src/shared/presets';
import {cutDuration, mainVideoTrack, trimItem, itemEnd} from '../src/shared/timeline';
import type {Asset, RawAnalysis, VideoItem} from '../src/shared/types';

const load = (n: string) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}.analysis.json`, import.meta.url), 'utf8')) as RawAnalysis;
const casting = load('casting');
const trailer = load('trailer');
const asset = {id: 'casting', duration: casting.duration, width: casting.width, height: casting.height} as Asset;
const footage = [{asset, analysis: casting}];
const sounds = {music: {'warm-lofi': {assetId: 'm1', duration: 96, bpm: 84}, driving: {assetId: 'm2', duration: 96, bpm: 124}, 'calm-pulse': {assetId: 'm3', duration: 96, bpm: 96}}, sfx: {pop: 'p', whoosh: 'w', tick: 't'}};
const brief = {...DEFAULT_BRIEF, targetDuration: 30};

describe('reference breakdown', () => {
  const b = buildBreakdown(trailer, 'Trailer');
  it('measures shots, pacing and audio from the file', () => {
    expect(b.stats.shotCount).toBeGreaterThan(10);
    expect(b.stats.avgShotLen).toBeGreaterThan(0.5);
    expect(b.stats.lufs).not.toBeNull();
    expect(b.pacing.length).toBeGreaterThan(3);
  });
  it('separates observations (measured) from inferences (heuristic)', () => {
    const obs = b.insights.filter((i) => i.kind === 'observation');
    const inf = b.insights.filter((i) => i.kind === 'inference');
    expect(obs.length).toBeGreaterThan(5);
    expect(inf.length).toBeGreaterThan(2);
    expect(obs.every((i) => i.source === 'measured')).toBe(true);
    expect(inf.every((i) => i.source !== 'measured' && i.confidence)).toBe(true);
  });
  it('reads on-screen text and finds the CTA ending', () => {
    expect(b.insights.some((i) => i.category === 'hook-visual' && /PEACH/i.test(i.text))).toBe(true);
    expect(b.features.endingType).toMatch(/cta|title/);
    expect(b.beats[0].role).toBe('hook');
  });
  it('produces an editable recipe that references craft, not content', () => {
    const r = recipeFromBreakdown(b, 'Trailer recipe', {width: 1920, height: 1080, assetId: 'trailer'});
    expect(r.sections.length).toBeGreaterThanOrEqual(3);
    expect(r.provenance.source).toBe('reference');
    expect(r.notes).toMatch(/no footage, music or graphics/i);
    for (const s of r.sections) expect(s.durationRange[1]).toBeGreaterThan(s.durationRange[0]);
  });
});

describe('speech units & takes', () => {
  it('groups retakes of the same line and picks one best take per line', () => {
    const units = buildUnits(footage);
    const takes = bestTakes(units);
    const jerks = takes.filter((u) => /jerk/i.test(u.text));
    expect(jerks).toHaveLength(1);
    expect(jerks[0].takes).toBeGreaterThanOrEqual(2);
  });
  it('matches cut-off deliveries to their full line', () => {
    expect(similarity('You have your robotics and I...', "Look, you have your robotics, you know, and I just want to be awesome in space.")).toBeGreaterThan(0.5);
    expect(similarity('Look out!', 'Look, we have to follow our passions.')).toBeLessThan(0.5);
  });
  it('stabilizes face identities left-to-right', () => {
    const s = stabilizeFaceTracks(casting);
    const ids = new Set(s.faces.flatMap((f) => f.faces.map((b) => b.track)));
    expect([...ids].sort()).toEqual([0, 1]);
  });
});

describe('first cuts', () => {
  const recipe = recipeFromBreakdown(buildBreakdown(trailer, 'T'), 'T recipe', {width: 1920, height: 1080, assetId: 'trailer'});
  const cuts = generateCuts({brief, footage, recipe, sounds});

  it('creates several distinct cuts', () => {
    expect(cuts.length).toBeGreaterThanOrEqual(3);
    const signatures = cuts.map((c) => mainVideoTrack(c)!.items.map((i) => (i as VideoItem).in.toFixed(1)).join(','));
    expect(new Set(signatures).size).toBe(cuts.length);
  });

  it('targets the brief platform aspect, not the reference aspect', () => {
    for (const c of cuts) expect(c.settings).toMatchObject({width: 1080, height: 1920, aspect: '9:16'});
  });

  it('builds clean timelines: no overlaps, no gaps, media within source bounds', () => {
    for (const c of cuts) {
      const items = mainVideoTrack(c)!.items as VideoItem[];
      for (let i = 0; i < items.length; i++) {
        expect(items[i].in).toBeGreaterThanOrEqual(0);
        expect(items[i].in + items[i].duration * items[i].speed).toBeLessThanOrEqual(casting.duration + 0.01);
        if (i) expect(Math.abs(items[i].start - itemEnd(items[i - 1]))).toBeLessThan(0.02);
      }
      expect(cutDuration(c)).toBeGreaterThan(8);
      expect(cutDuration(c)).toBeLessThan(brief.targetDuration * 1.6);
    }
  });

  it('reframes landscape footage on faces (focus is not stuck in the centre)', () => {
    const xs = cuts.flatMap((c) => mainVideoTrack(c)!.items.map((i) => (i as VideoItem).framing[0].value.x));
    expect(xs.some((x) => Math.abs(x - 0.5) > 0.1)).toBe(true);
  });

  it('labels provenance and explains itself', () => {
    for (const c of cuts) {
      expect(c.rationale.length).toBeGreaterThan(1);
      for (const t of c.tracks) for (const i of t.items) expect(i.provenance.source).toBeTruthy();
      const music = c.tracks.flatMap((t) => t.items).filter((i) => i.type === 'audio' && i.role === 'music');
      for (const m of music) expect(m.provenance.source).toBe('generated-asset');
    }
    const ph = cuts.flatMap((c) => c.tracks.flatMap((t) => t.items)).filter((i) => i.type === 'placeholder');
    for (const p of ph) expect(p.type === 'placeholder' && p.includeInRender).toBe(false);
  });

  it('regenerates only AI items inside the range and keeps human edits', () => {
    const cut = cuts.find((c) => c.strategy === 'hook-first')!;
    const v = mainVideoTrack(cut)!.items;
    // a person edits the 2nd clip
    const edited = trimItem(cut, v[1].id, 'end', itemEnd(v[1]) - 0.1, {ripple: true});
    const keep = mainVideoTrack(edited)!.items[1];
    const res = regenerateRange(edited, [0, 12], {brief, footage, sounds}, 1);
    const after = mainVideoTrack(res.cut)!.items;
    const kept = after.find((i) => i.id === keep.id)!;
    expect(kept).toBeTruthy();
    expect((kept as VideoItem).in).toBe((keep as VideoItem).in);
    expect(kept.duration).toBe(keep.duration);
    expect(res.changed).toBeGreaterThan(0);
    expect(res.kept).toBeGreaterThan(0);
    // still a contiguous timeline
    for (let i = 1; i < after.length; i++) expect(Math.abs(after[i].start - itemEnd(after[i - 1]))).toBeLessThan(0.05);
  });

  it('makes hook variants that open differently', () => {
    const vs = hookVariants({brief, footage, sounds}, 3);
    expect(vs.length).toBeGreaterThanOrEqual(2);
    const firsts = vs.map((c) => (mainVideoTrack(c)!.items[0] as VideoItem).in.toFixed(1));
    expect(new Set(firsts).size).toBe(vs.length);
    expect(new Set(vs.map((v) => v.variantOf)).size).toBe(1);
  });

  it('reframes a cut to another aspect ratio', () => {
    const r = reframeCut(cuts[0], '16:9', footage);
    expect(r.settings).toMatchObject({width: 1920, height: 1080, aspect: '16:9'});
  });

  it('ships built-in recipe presets', () => {
    const ps = presetRecipes();
    expect(ps.length).toBeGreaterThanOrEqual(4);
    const c = generateCuts({brief, footage, recipe: ps[0], sounds, strategies: ['recipe']});
    expect(c).toHaveLength(1);
    expect(c[0].recipeId).toBe(ps[0].id);
  });
});
