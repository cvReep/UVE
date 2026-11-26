// Trend Lab logic. The entries below are TEST FIXTURES (synthetic), used only
// to verify the statistics — the app never ships or displays invented data.
import {describe, expect, it} from 'vitest';
import {bestPostingTime, computeFindings, parseCsv, rowsFromCsv, templateFromFindings, type LibraryEntry} from '../src/shared/engine/trends';
import type {ReferenceFeatures} from '../src/shared/types';

const feat = (over: Partial<ReferenceFeatures> = {}): ReferenceFeatures => ({
  hookType: 'question', textInHook: true, faceInFirstSecond: true, firstCutAt: 0.8, cutsPerMinute: 30, avgShotLen: 2, durationBucket: '15–35s',
  captionPosition: 'middle', textCase: 'mixed', musicPresent: true, tempoBucket: '90–120 BPM', cutsOnBeat: false, speechLed: true, endingType: 'cta-card',
  dominantTransition: 'cut', colorMood: 'bright, natural, warm', patternInterrupts: 2, ...over,
});
const entry = (i: number, f: Partial<ReferenceFeatures>, metrics?: Record<string, number>): LibraryEntry => ({
  assetId: `a${i}`, name: `Example ${i}`, addedAt: `2026-0${(i % 9) + 1}-01T00:00:00Z`, origin: 'user-file', niche: 'cooking', platform: 'instagram',
  features: feat(f), stats: {duration: 30} as LibraryEntry['stats'],
  metrics: metrics ? {values: metrics, source: 'csv-import', fetchedAt: '2026-10-01'} : undefined,
});

describe('computeFindings', () => {
  it('needs at least two examples and says so', () => {
    expect(computeFindings([entry(1, {})]).findings).toHaveLength(0);
    expect(computeFindings([entry(1, {})]).note).toMatch(/at least 2/);
  });

  it('reports recurring components with sample size, evidence and sources', () => {
    const es = [entry(1, {}), entry(2, {}), entry(3, {hookType: 'statement', textInHook: false})];
    const {findings} = computeFindings(es);
    const hook = findings.find((f) => f.dimension === 'hookType')!;
    expect(hook.value).toBe('question');
    expect(hook.prevalence).toEqual({count: 2, n: 3});
    expect(hook.evidence.map((e) => e.assetId)).toEqual(['a1', 'a2']);
    expect(hook.confidence).toBe('low');
    expect(hook.measured).toBeUndefined();
    expect(hook.confidenceReason).toMatch(/No measured performance/);
    expect(hook.sources.length).toBe(2);
  });

  it('only compares performance when enough measured data exists, and labels it as correlation', () => {
    const es = [
      entry(1, {}, {averageViewPercentage: 70}), entry(2, {}, {averageViewPercentage: 64}), entry(3, {}, {averageViewPercentage: 66}),
      entry(4, {hookType: 'statement'}, {averageViewPercentage: 40}), entry(5, {hookType: 'statement'}, {averageViewPercentage: 50}), entry(6, {}),
    ];
    const hook = computeFindings(es).findings.find((f) => f.dimension === 'hookType')!;
    expect(hook.measured).toMatchObject({metric: 'averageViewPercentage', nWith: 3, nWithout: 2});
    expect(hook.measured!.withMean).toBeGreaterThan(hook.measured!.withoutMean);
    expect(hook.measured!.note).toMatch(/Correlation/);
    expect(hook.confidence).toBe('medium');
  });

  it('filters by niche', () => {
    const es = [entry(1, {}), entry(2, {}), {...entry(3, {}), niche: 'gaming'}];
    expect(computeFindings(es, {niche: 'gaming'}).n).toBe(1);
  });

  it('turns findings into an original template recipe', () => {
    const {findings} = computeFindings([entry(1, {}), entry(2, {}), entry(3, {})]);
    const r = templateFromFindings(findings.filter((f) => ['textInHook', 'captionPosition', 'endingType'].includes(f.dimension)), 'Mine');
    expect(r.hook.textOnScreen).toBe(true);
    expect(r.captions.position).toBe('center');
    expect(r.ending.type).toBe('cta-card');
    expect(r.sources.some((s) => s.kind === 'trend-pattern')).toBe(true);
    expect(r.notes).toMatch(/not a copy/);
  });
});

describe('analytics CSV import', () => {
  it('parses quoted CSV with commas and newlines', () => {
    expect(parseCsv('a,b\n"x, y","multi\nline"\n')).toEqual([['a', 'b'], ['x, y', 'multi\nline']]);
  });
  it('maps YouTube Studio style headers and durations', () => {
    const csv = 'Video title,Video publish time,Views,Average view duration,Average percentage viewed (%),Mystery\n"My video",2026-10-01,"1,200",0:42,55.5,9';
    const {rows, unknownColumns} = rowsFromCsv(csv);
    expect(rows[0]).toMatchObject({title: 'My video', values: {views: 1200, averageViewDuration: 42, averageViewPercentage: 55.5}});
    expect(rows[0].publishedAt).toMatch(/^2026-10-01/);
    expect(unknownColumns).toEqual(['mystery']);
  });
  it('gives no posting-time "finding" from thin data', () => {
    const {rows} = rowsFromCsv('title,date,views\nA,2026-10-01T18:00:00Z,10\nB,2026-10-02T09:00:00Z,20');
    expect(bestPostingTime(rows)).toBeNull();
  });
});
