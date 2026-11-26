import {describe, expect, it} from 'vitest';
import {emptyCut, videoItem} from '../src/shared/factory';
import {deriveWords, groupWords, toSrt, wordId} from '../src/shared/captions';
import {insertItem, mainVideoTrack, moveItem, trimItem} from '../src/shared/timeline';
import {duckDbAt, fadeGain, speechIntervals, dbToGain} from '../src/shared/audio';
import type {Transcript} from '../src/shared/types';

const tr: Transcript = {
  engine: 'test', language: 'en', segments: [],
  words: [
    {w: 'Why', start: 10.0, end: 10.2, p: 0.9}, {w: "don't", start: 10.2, end: 10.4, p: 0.9}, {w: 'you', start: 10.4, end: 10.5, p: 0.9},
    {w: 'um', start: 10.6, end: 10.9, p: 0.5}, {w: 'admit', start: 11.0, end: 11.3, p: 0.9}, {w: 'it?', start: 11.3, end: 11.6, p: 0.9},
    {w: 'Fine.', start: 13.0, end: 13.4, p: 0.9},
  ],
};

function cutWith(start: number, inPt: number, dur: number) {
  let c = emptyCut('c', '9:16');
  c = insertItem(c, mainVideoTrack(c)!.id, videoItem({id: 'v', assetId: 'a', start, duration: dur, in: inPt}));
  return c;
}

describe('captions', () => {
  it('derives word times in timeline space from the clip under them', () => {
    const c = cutWith(2, 10, 4);
    const w = deriveWords(c, {a: tr});
    expect(w[0]).toMatchObject({text: 'Why', start: 2});
    expect(w.find((x) => x.text === 'admit')!.start).toBeCloseTo(3);
  });

  it('follows clips when they are moved or trimmed', () => {
    const c = cutWith(2, 10, 4);
    const moved = moveItem(c, 'v', 5);
    expect(deriveWords(moved, {a: tr})[0].start).toBeCloseTo(5);
    const trimmed = trimItem(c, 'v', 'start', 3); // drops words before source 11.0
    const words = deriveWords(trimmed, {a: tr}).map((x) => x.text);
    expect(words).not.toContain('Why');
    expect(words[0]).toBe('admit');
  });

  it('removes fillers and applies per-cut overrides', () => {
    const base = cutWith(0, 10, 4);
    expect(deriveWords(base, {a: tr}).map((x) => x.text)).not.toContain('um');
    const c = {...base, captions: {...base.captions, overrides: {[wordId('a', 4)]: {text: 'ADMIT', emphasis: true}, [wordId('a', 0)]: {hidden: true}}}};
    const w = deriveWords(c, {a: tr});
    expect(w.map((x) => x.text)).toEqual(["don't", 'you', 'ADMIT', 'it?', 'Fine.']);
    expect(w.find((x) => x.text === 'ADMIT')!.emphasis).toBe(true);
  });

  it('groups words by count, punctuation and pauses; groups never overlap', () => {
    const c = cutWith(0, 10, 4);
    const groups = groupWords(deriveWords(c, {a: tr}), {maxWords: 3, maxChars: 30});
    expect(groups.map((g) => g.words.map((w) => w.text).join(' '))).toEqual(["Why don't you", 'admit it?', 'Fine.']);
    for (let i = 1; i < groups.length; i++) expect(groups[i].start).toBeGreaterThanOrEqual(groups[i - 1].end - 1e-9);
  });

  it('exports valid SRT', () => {
    const c = cutWith(0, 10, 4);
    const srt = toSrt(groupWords(deriveWords(c, {a: tr}), {maxWords: 3, maxChars: 30}));
    expect(srt).toMatch(/^1\n00:00:00,000 --> 00:00:0\d,\d{3}\nWhy don't you\n/);
  });
});

describe('audio envelopes (shared by preview and render)', () => {
  it('fades with equal-power curves and is 1 in the middle', () => {
    expect(fadeGain(0, 10, 1, 1)).toBe(0);
    expect(fadeGain(5, 10, 1, 1)).toBe(1);
    expect(fadeGain(10, 10, 1, 1)).toBeCloseTo(0);
    expect(fadeGain(0.5, 10, 1, 0)).toBeCloseTo(Math.sin(Math.PI / 4));
  });
  it('ducks fully inside speech and releases smoothly after', () => {
    const iv = speechIntervals([{id: '1', text: 'a', start: 1, end: 2, emphasis: false, breakAfter: false}, {id: '2', text: 'b', start: 2.2, end: 3, emphasis: false, breakAfter: false}]);
    expect(iv).toEqual([{start: 1, end: 3}]);
    expect(duckDbAt(2, iv, -10)).toBe(-10);
    expect(duckDbAt(3.2, iv, -10)).toBeLessThan(0);
    expect(duckDbAt(3.2, iv, -10)).toBeGreaterThan(-10);
    expect(duckDbAt(5, iv, -10)).toBeCloseTo(0);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 2);
  });
});
