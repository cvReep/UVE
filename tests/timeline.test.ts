import {describe, expect, it} from 'vitest';
import {emptyCut, textItem, videoItem} from '../src/shared/factory';
import {
  closeGap, cutDuration, deleteItems, findItem, insertItem, interpolateFraming, mainVideoTrack, moveItem, snap, snapPoints, sourceToTimeline,
  splitAt, splitItem, trackGaps, trimItem, upsertFramingKeyframe,
} from '../src/shared/timeline';
import type {Cut, VideoItem} from '../src/shared/types';

const assets = (id: string) => (id === 'a' ? {duration: 60} : undefined);

function threeClips(): Cut {
  let c = emptyCut('t', '9:16');
  const v1 = mainVideoTrack(c)!.id;
  c = insertItem(c, v1, videoItem({id: 'c1', assetId: 'a', start: 0, duration: 2, in: 10, provenance: {source: 'heuristic'}}), {byHuman: false});
  c = insertItem(c, v1, videoItem({id: 'c2', assetId: 'a', start: 2, duration: 3, in: 20, provenance: {source: 'heuristic'}}), {byHuman: false});
  c = insertItem(c, v1, videoItem({id: 'c3', assetId: 'a', start: 5, duration: 2, in: 30, provenance: {source: 'heuristic'}}), {byHuman: false});
  return c;
}
const v1Items = (c: Cut) => mainVideoTrack(c)!.items as VideoItem[];

describe('timeline operations', () => {
  it('splits a clip into two contiguous pieces with correct source in-points', () => {
    const c = threeClips();
    const {cut, rightId} = splitItem(c, 'c2', 3.5);
    const items = v1Items(cut);
    expect(items).toHaveLength(4);
    const left = items.find((i) => i.id === 'c2')!;
    const right = items.find((i) => i.id === rightId)!;
    expect(left.duration).toBeCloseTo(1.5);
    expect(right.start).toBeCloseTo(3.5);
    expect(right.duration).toBeCloseTo(1.5);
    expect(right.in).toBeCloseTo(21.5);
    expect(cutDuration(cut)).toBeCloseTo(7);
  });

  it('is immutable — the original cut is untouched (undo-safe)', () => {
    const c = threeClips();
    const snapshot = JSON.stringify(c);
    splitAt(c, 3, undefined);
    trimItem(c, 'c1', 'end', 1);
    moveItem(c, 'c3', 10);
    expect(JSON.stringify(c)).toBe(snapshot);
  });

  it('marks AI items as human-edited when a person changes them, and not when the engine does', () => {
    const c = threeClips();
    const byPerson = trimItem(c, 'c1', 'end', 1.5, {assets});
    expect(findItem(byPerson, 'c1')!.item.provenance.humanEdited).toBe(true);
    const byEngine = trimItem(c, 'c1', 'end', 1.5, {assets, byHuman: false});
    expect(findItem(byEngine, 'c1')!.item.provenance.humanEdited).toBeFalsy();
  });

  it('trims the head, shifting the source in-point, and never reveals media before frame 0', () => {
    const c = threeClips();
    const t = trimItem(c, 'c2', 'start', 2.5, {assets});
    const it = findItem(t, 'c2')!.item as VideoItem;
    expect(it.start).toBeCloseTo(2.5);
    expect(it.in).toBeCloseTo(20.5);
    expect(it.duration).toBeCloseTo(2.5);
    // try to extend before source start (in=10 at start 0 → cannot go earlier than start-10, clamped at 0)
    const t2 = trimItem(c, 'c1', 'start', -50, {assets});
    expect(findItem(t2, 'c1')!.item.start).toBe(0);
  });

  it('cannot extend a clip past the end of its source media', () => {
    let c = emptyCut('t', '9:16');
    c = insertItem(c, mainVideoTrack(c)!.id, videoItem({id: 'x', assetId: 'a', start: 0, duration: 5, in: 58}));
    const t = trimItem(c, 'x', 'end', 30, {assets});
    expect(findItem(t, 'x')!.item.duration).toBeCloseTo(2); // only 2 s of media left after in=58
  });

  it('ripple trim of a clip end shifts everything after it', () => {
    const c = threeClips();
    const t = trimItem(c, 'c1', 'end', 1, {ripple: true, assets});
    expect(findItem(t, 'c2')!.item.start).toBeCloseTo(1);
    expect(findItem(t, 'c3')!.item.start).toBeCloseTo(4);
    expect(trackGaps(mainVideoTrack(t)!, cutDuration(t))).toHaveLength(0);
  });

  it('ripple delete closes the gap; plain delete leaves it', () => {
    const c = threeClips();
    const plain = deleteItems(c, ['c2']);
    expect(findItem(plain, 'c3')!.item.start).toBeCloseTo(5);
    expect(trackGaps(mainVideoTrack(plain)!, 7)).toEqual([{start: 2, end: 5}]);
    const ripple = deleteItems(c, ['c2'], {ripple: true});
    expect(findItem(ripple, 'c3')!.item.start).toBeCloseTo(2);
    const closed = closeGap(plain, mainVideoTrack(plain)!.id, 3);
    expect(findItem(closed, 'c3')!.item.start).toBeCloseTo(2);
  });

  it('main-track ripple keeps titles in sync (CapCut-style magnet)', () => {
    let c = threeClips();
    const t1 = c.tracks.find((t) => t.name.startsWith('T1'))!.id;
    c = insertItem(c, t1, textItem('title', 'Hi', {id: 'title', start: 5.2, duration: 1}));
    const r = deleteItems(c, ['c2'], {ripple: true});
    expect(findItem(r, 'title')!.item.start).toBeCloseTo(2.2);
  });

  it('moving onto another clip overwrites the overlapped range (non-ripple)', () => {
    const c = threeClips();
    const m = moveItem(c, 'c3', 1);
    const items = v1Items(m);
    const c1 = items.find((i) => i.id === 'c1')!;
    expect(c1.duration).toBeCloseTo(1); // trimmed where c3 landed
    const c3 = items.find((i) => i.id === 'c3')!;
    expect(c3.start).toBeCloseTo(1);
    // no overlaps remain
    const sorted = [...items].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i].start).toBeGreaterThanOrEqual(sorted[i - 1].start + sorted[i - 1].duration - 1e-6);
  });

  it('ripple move (insert) pushes later clips instead of overwriting', () => {
    const c = threeClips();
    const m = moveItem(c, 'c3', 2, {ripple: true});
    expect(findItem(m, 'c3')!.item.start).toBeCloseTo(2);
    expect(findItem(m, 'c2')!.item.start).toBeCloseTo(4);
    expect(cutDuration(m)).toBeCloseTo(7);
  });

  it('snaps to nearby edit points within the threshold only', () => {
    const c = threeClips();
    const pts = snapPoints(c, new Set(['c3']), [6.5]);
    expect(snap(2.04, pts, 0.1)).toEqual({t: 2, snappedTo: 2});
    expect(snap(6.45, pts, 0.1).t).toBe(6.5);
    expect(snap(3.5, pts, 0.1).snappedTo).toBeNull();
  });

  it('interpolates framing keyframes and splits them continuously', () => {
    let c = threeClips();
    c = upsertFramingKeyframe(c, 'c2', 0, {x: 0.2, y: 0.5, zoom: 1});
    c = upsertFramingKeyframe(c, 'c2', 2, {x: 0.8, y: 0.5, zoom: 1.2});
    const it = findItem(c, 'c2')!.item as VideoItem;
    const mid = interpolateFraming(it.framing, 1);
    expect(mid.x).toBeGreaterThan(0.2);
    expect(mid.x).toBeLessThan(0.8);
    const {cut, rightId} = splitItem(c, 'c2', 3);
    const right = findItem(cut, rightId!)!.item as VideoItem;
    // the right piece starts exactly where the framing was at the split point
    expect(interpolateFraming(right.framing, 0).x).toBeCloseTo(interpolateFraming(it.framing, 1).x, 5);
  });

  it('maps source time to timeline time through the clips', () => {
    const c = threeClips();
    expect(sourceToTimeline(mainVideoTrack(c)!, 'a', 21)).toBeCloseTo(3);
    expect(sourceToTimeline(mainVideoTrack(c)!, 'a', 15)).toBeNull();
  });

  it('locked tracks reject edits', () => {
    let c = threeClips();
    c = {...c, tracks: c.tracks.map((t) => (t.kind === 'video' ? {...t, locked: true} : t))};
    expect(deleteItems(c, ['c1'])).toEqual(c);
    expect(findItem(moveItem(c, 'c1', 3), 'c1')!.item.start).toBe(0);
  });
});
