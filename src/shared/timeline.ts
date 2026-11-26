// Pure, immutable timeline operations. Used by the editor UI (with undo/redo),
// the first-cut engine, section regeneration and the tests.
import {produce, current, isDraft, type Draft} from 'immer';
import type {
  AudioItem, Cut, Framing, Keyframe, TimelineItem, Track, TrackKind, VideoItem, ImageItem,
} from './types';

export type AssetLookup = (assetId: string) => {duration: number} | undefined;

export interface EditOptions {
  ripple?: boolean;
  /** Mark touched AI items as human-edited (default true). The engine passes false. */
  byHuman?: boolean;
  assets?: AssetLookup;
}

const EPS = 1e-6;
let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1_000_000;
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${rnd}`;
}

export const itemEnd = (it: {start: number; duration: number}) => it.start + it.duration;
export const isSourced = (it: TimelineItem): it is VideoItem | AudioItem => it.type === 'video' || it.type === 'audio';
export const hasFraming = (it: TimelineItem): it is VideoItem | ImageItem => it.type === 'video' || it.type === 'image';

export function quantize(t: number, fps: number): number {
  return Math.round(t * fps) / fps;
}

export function cutDuration(cut: Cut, includeHidden = true): number {
  let end = 0;
  for (const tr of cut.tracks) {
    if (!includeHidden && tr.hidden) continue;
    for (const it of tr.items) {
      if (it.type === 'placeholder' && !it.includeInRender && !includeHidden) continue;
      end = Math.max(end, itemEnd(it));
    }
  }
  return end;
}

export function findItem(cut: Cut, id: string): {track: Track; item: TimelineItem; index: number} | null {
  for (const track of cut.tracks) {
    const index = track.items.findIndex((i) => i.id === id);
    if (index >= 0) return {track, item: track.items[index], index};
  }
  return null;
}

function findDraft(cut: Draft<Cut>, id: string) {
  for (const track of cut.tracks) {
    const index = track.items.findIndex((i) => i.id === id);
    if (index >= 0) return {track, item: track.items[index], index};
  }
  return null;
}

function touch(item: Draft<TimelineItem>, opts: EditOptions) {
  if (opts.byHuman === false) return;
  if (item.provenance.source !== 'human') {
    item.provenance.humanEdited = true;
    item.provenance.editedAt = new Date().toISOString();
  }
}

function sortTrack(track: Draft<Track>) {
  track.items.sort((a, b) => a.start - b.start);
}

/** Maximum timeline duration an item may have given its source media. */
function maxDurationFor(item: TimelineItem, assets?: AssetLookup): number {
  if (!isSourced(item) || !assets) return Infinity;
  const a = assets(item.assetId);
  if (!a) return Infinity;
  const speed = item.type === 'video' ? item.speed : 1;
  return Math.max(0, (a.duration - item.in) / speed);
}

// ── Framing keyframes ───────────────────────────────────────────────────────

const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

export function interpolateFraming(kfs: Keyframe<Framing>[], t: number): Framing {
  if (!kfs.length) return {x: 0.5, y: 0.5, zoom: 1};
  if (t <= kfs[0].t) return kfs[0].value;
  const last = kfs[kfs.length - 1];
  if (t >= last.t) return last.value;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (t >= a.t && t <= b.t) {
      if (a.ease === 'hold') return a.value;
      const span = Math.max(EPS, b.t - a.t);
      let p = (t - a.t) / span;
      if (a.ease !== 'linear') p = easeInOut(p);
      return {
        x: a.value.x + (b.value.x - a.value.x) * p,
        y: a.value.y + (b.value.y - a.value.y) * p,
        zoom: a.value.zoom + (b.value.zoom - a.value.zoom) * p,
      };
    }
  }
  return last.value;
}

function splitKeyframes(kfs: Keyframe<Framing>[], offset: number): [Keyframe<Framing>[], Keyframe<Framing>[]] {
  if (!kfs.length) return [[], []];
  const at = interpolateFraming(kfs, offset);
  const left = kfs.filter((k) => k.t < offset - EPS);
  const right = kfs.filter((k) => k.t > offset + EPS).map((k) => ({...k, t: k.t - offset}));
  const prev = [...kfs].reverse().find((k) => k.t <= offset);
  const ease = prev?.ease ?? 'ease';
  left.push({t: offset, value: at, ease});
  right.unshift({t: 0, value: at, ease});
  return [left, right];
}

function shiftKeyframesForHeadTrim(kfs: Keyframe<Framing>[], delta: number): Keyframe<Framing>[] {
  if (!kfs.length) return kfs;
  if (delta > 0) {
    const [, right] = splitKeyframes(kfs, delta);
    return right;
  }
  return kfs.map((k, i) => ({...k, t: i === 0 ? 0 : k.t - delta}));
}

// ── Overlap resolution (overwrite semantics) ────────────────────────────────

/** Deep copy that also works on Immer drafts (proxies can't be structuredClone'd). */
export function plainClone<T>(x: T): T {
  return structuredClone(isDraft(x) ? current(x as Draft<T>) as T : x);
}

function cloneWithId<T extends TimelineItem>(it: T): T {
  return {...plainClone(it), id: uid(it.type)};
}

function trimHead(it: Draft<TimelineItem>, newStart: number) {
  const delta = newStart - it.start;
  if (isSourced(it as TimelineItem)) {
    const speed = it.type === 'video' ? it.speed : 1;
    (it as Draft<VideoItem | AudioItem>).in += delta * speed;
  }
  if (hasFraming(it as TimelineItem)) {
    const f = it as Draft<VideoItem | ImageItem>;
    f.framing = shiftKeyframesForHeadTrim(f.framing as Keyframe<Framing>[], delta) as Draft<Keyframe<Framing>>[];
  }
  it.start = newStart;
  it.duration -= delta;
}

/** Remove/trim/split anything on `track` overlapping [s, e) except `keepId`. */
function overwriteRange(track: Draft<Track>, s: number, e: number, keepId?: string) {
  const out: Draft<TimelineItem>[] = [];
  for (const it of track.items) {
    if (it.id === keepId) { out.push(it); continue; }
    const is = it.start;
    const ie = itemEnd(it);
    if (ie <= s + EPS || is >= e - EPS) { out.push(it); continue; }
    if (is >= s - EPS && ie <= e + EPS) continue; // fully covered → removed
    if (is < s && ie > e) {
      // straddles: split into left and right remnants
      const right = cloneWithId(it as TimelineItem) as Draft<TimelineItem>;
      it.duration = s - is;
      trimHead(right, e);
      if ('transitionIn' in right) delete (right as Draft<VideoItem>).transitionIn;
      out.push(it, right);
      continue;
    }
    if (is < s) { it.duration = s - is; out.push(it); continue; }
    trimHead(it, e);
    out.push(it);
  }
  track.items = out;
  sortTrack(track);
}

/** Shift every item starting at or after `from` by `delta` on the given tracks. */
function rippleShift(tracks: Draft<Track>[], from: number, delta: number, exclude = new Set<string>()) {
  for (const tr of tracks) {
    if (tr.locked) continue;
    for (const it of tr.items) {
      if (exclude.has(it.id)) continue;
      if (it.start >= from - EPS) it.start = Math.max(0, it.start + delta);
    }
    sortTrack(tr);
  }
}

function rippleTracks(cut: Draft<Cut>, track: Draft<Track>): Draft<Track>[] {
  // Ripple edits on the main video track keep every unlocked track in sync
  // (CapCut-style "main track magnet"). Elsewhere they are track-local.
  const main = mainVideoTrack(cut as Cut);
  return main && main.id === track.id ? cut.tracks : [track];
}

export function mainVideoTrack(cut: Cut): Track | undefined {
  return cut.tracks.find((t) => t.id === cut.captions.sourceTrackId) ?? cut.tracks.find((t) => t.kind === 'video');
}

// ── Public operations ───────────────────────────────────────────────────────

export function insertItem(cut: Cut, trackId: string, item: TimelineItem, opts: EditOptions = {}): Cut {
  return produce(cut, (d) => {
    const track = d.tracks.find((t) => t.id === trackId);
    if (!track) throw new Error(`Track ${trackId} not found`);
    if (track.locked) return;
    const it = plainClone(item) as Draft<TimelineItem>;
    if (opts.ripple) {
      // split anything straddling the insert point, then push later items right
      for (const other of [...track.items]) {
        if (other.start < it.start - EPS && itemEnd(other) > it.start + EPS) {
          const right = cloneWithId(other as TimelineItem) as Draft<TimelineItem>;
          other.duration = it.start - other.start;
          trimHead(right, it.start);
          track.items.push(right);
        }
      }
      rippleShift(rippleTracks(d, track), it.start, it.duration);
      track.items.push(it);
    } else {
      track.items.push(it);
      overwriteRange(track, it.start, itemEnd(it), it.id);
    }
    sortTrack(track);
    d.updatedAt = new Date().toISOString();
  });
}

export function moveItem(cut: Cut, id: string, newStart: number, opts: EditOptions & {trackId?: string} = {}): Cut {
  return produce(cut, (d) => {
    const found = findDraft(d, id);
    if (!found || found.track.locked) return;
    const {item} = found;
    let track = found.track;
    newStart = Math.max(0, newStart);
    if (opts.trackId && opts.trackId !== track.id) {
      const target = d.tracks.find((t) => t.id === opts.trackId);
      if (!target || target.locked || !trackAccepts(target.kind, item.type)) return;
      track.items.splice(found.index, 1);
      target.items.push(item);
      track = target;
    }
    const oldStart = item.start;
    if (opts.ripple) {
      // Remove the gap left behind, then insert at the new position.
      const tracks = rippleTracks(d, track);
      const dur = item.duration;
      rippleShift(tracks, oldStart + dur, -dur, new Set([id]));
      const target = newStart > oldStart ? Math.max(0, newStart - dur) : newStart;
      item.start = target;
      for (const other of [...track.items]) {
        if (other.id === id) continue;
        if (other.start < target - EPS && itemEnd(other) > target + EPS) {
          const right = cloneWithId(other as TimelineItem) as Draft<TimelineItem>;
          other.duration = target - other.start;
          trimHead(right, target);
          track.items.push(right);
        }
      }
      rippleShift(tracks, target, dur, new Set([id]));
    } else {
      item.start = newStart;
      overwriteRange(track, item.start, itemEnd(item), id);
    }
    touch(item, opts);
    sortTrack(track);
    d.updatedAt = new Date().toISOString();
  });
}

export function trackAccepts(kind: TrackKind, type: TimelineItem['type']): boolean {
  switch (kind) {
    case 'video': return type === 'video' || type === 'image' || type === 'placeholder';
    case 'overlay': return type === 'video' || type === 'image' || type === 'placeholder';
    case 'text': return type === 'text';
    case 'audio': return type === 'audio' || type === 'placeholder';
  }
}

const MIN_DUR = 1 / 30;

export function trimItem(cut: Cut, id: string, edge: 'start' | 'end', time: number, opts: EditOptions = {}): Cut {
  return produce(cut, (d) => {
    const found = findDraft(d, id);
    if (!found || found.track.locked) return;
    const {item, track} = found;
    const end = itemEnd(item);
    if (edge === 'end') {
      const maxDur = maxDurationFor(item as TimelineItem, opts.assets);
      const newDur = Math.max(MIN_DUR, Math.min(time - item.start, maxDur));
      const delta = newDur - item.duration;
      if (Math.abs(delta) < EPS) return;
      if (opts.ripple) {
        rippleShift(rippleTracks(d, track), end, delta, new Set([id]));
        item.duration = newDur;
      } else {
        item.duration = newDur;
        if (delta > 0) overwriteRange(track, item.start, itemEnd(item), id);
      }
    } else {
      let newStart = Math.min(time, end - MIN_DUR);
      // Can't reveal media before the source's first frame.
      if (isSourced(item as TimelineItem)) {
        const speed = item.type === 'video' ? (item as VideoItem).speed : 1;
        const minStart = item.start - (item as VideoItem | AudioItem).in / speed;
        newStart = Math.max(newStart, minStart);
      }
      newStart = Math.max(0, newStart);
      const delta = newStart - item.start;
      if (Math.abs(delta) < EPS) return;
      if (opts.ripple) {
        // Ripple head-trim: the clip keeps its position; later material slides.
        const keepStart = item.start;
        trimHead(item, newStart);
        item.start = keepStart;
        rippleShift(rippleTracks(d, track), keepStart + 1e-3, -delta, new Set([id]));
      } else {
        trimHead(item, newStart);
        if (delta < 0) overwriteRange(track, item.start, itemEnd(item), id);
      }
    }
    touch(item, opts);
    sortTrack(track);
    d.updatedAt = new Date().toISOString();
  });
}

/** Split one item at timeline time t. Returns the new cut and the id of the right-hand piece. */
export function splitItem(cut: Cut, id: string, t: number, opts: EditOptions = {}): {cut: Cut; rightId: string | null} {
  let rightId: string | null = null;
  const next = produce(cut, (d) => {
    const found = findDraft(d, id);
    if (!found || found.track.locked) return;
    const {item, track} = found;
    if (t <= item.start + MIN_DUR / 2 || t >= itemEnd(item) - MIN_DUR / 2) return;
    const offset = t - item.start;
    const right = cloneWithId(item as TimelineItem) as Draft<TimelineItem>;
    rightId = right.id;
    item.duration = offset;
    right.start = t;
    right.duration -= offset;
    if (isSourced(right as TimelineItem)) {
      const speed = right.type === 'video' ? (right as VideoItem).speed : 1;
      (right as Draft<VideoItem | AudioItem>).in += offset * speed;
      (item as Draft<VideoItem | AudioItem>).fadeOut = 0;
      (right as Draft<VideoItem | AudioItem>).fadeIn = 0;
    }
    if (hasFraming(item as TimelineItem)) {
      const [l, r] = splitKeyframes((item as VideoItem).framing, offset);
      (item as Draft<VideoItem>).framing = l as Draft<Keyframe<Framing>>[];
      (right as Draft<VideoItem>).framing = r as Draft<Keyframe<Framing>>[];
      delete (right as Draft<VideoItem>).transitionIn;
    }
    touch(item, opts);
    touch(right, opts);
    track.items.push(right);
    sortTrack(track);
    d.updatedAt = new Date().toISOString();
  });
  return {cut: next, rightId};
}

/** Split every unlocked item under the playhead (or only the given ids). */
export function splitAt(cut: Cut, t: number, ids?: string[], opts: EditOptions = {}): Cut {
  let out = cut;
  const targets: string[] = [];
  for (const tr of cut.tracks) {
    if (tr.locked) continue;
    for (const it of tr.items) {
      if ((!ids || ids.includes(it.id)) && it.start < t && itemEnd(it) > t) targets.push(it.id);
    }
  }
  for (const id of targets) out = splitItem(out, id, t, opts).cut;
  return out;
}

export function deleteItems(cut: Cut, ids: string[], opts: EditOptions = {}): Cut {
  return produce(cut, (d) => {
    // Process right-to-left so ripple shifts don't disturb pending deletions.
    const targets = ids
      .map((id) => findDraft(d, id))
      .filter((f): f is NonNullable<typeof f> => !!f && !f.track.locked)
      .sort((a, b) => b.item.start - a.item.start);
    for (const f of targets) {
      const idx = f.track.items.findIndex((i) => i.id === f.item.id);
      if (idx < 0) continue;
      const {start, duration} = f.track.items[idx];
      f.track.items.splice(idx, 1);
      if (opts.ripple) rippleShift(rippleTracks(d, f.track), start + duration, -duration);
    }
    d.updatedAt = new Date().toISOString();
  });
}

/** Close the gap on `trackId` that contains time t (ripple). */
export function closeGap(cut: Cut, trackId: string, t: number): Cut {
  return produce(cut, (d) => {
    const track = d.tracks.find((tr) => tr.id === trackId);
    if (!track) return;
    const sorted = [...track.items].sort((a, b) => a.start - b.start);
    let prevEnd = 0;
    for (const it of sorted) {
      if (t >= prevEnd && t < it.start) {
        rippleShift(rippleTracks(d, track), it.start, -(it.start - prevEnd));
        return;
      }
      prevEnd = Math.max(prevEnd, itemEnd(it));
    }
  });
}

export function updateItem<T extends TimelineItem>(cut: Cut, id: string, patch: Partial<T> | ((d: Draft<T>) => void), opts: EditOptions = {}): Cut {
  return produce(cut, (d) => {
    const found = findDraft(d, id);
    if (!found) return;
    if (typeof patch === 'function') patch(found.item as Draft<T>);
    else Object.assign(found.item, patch);
    touch(found.item, opts);
    d.updatedAt = new Date().toISOString();
  });
}

export function upsertFramingKeyframe(cut: Cut, id: string, t: number, value: Framing, opts: EditOptions = {}): Cut {
  return updateItem<VideoItem>(cut, id, (it) => {
    const kfs = it.framing;
    const at = kfs.findIndex((k) => Math.abs(k.t - t) < 1 / 60);
    if (at >= 0) kfs[at].value = value;
    else kfs.push({t, value, ease: 'ease'});
    kfs.sort((a, b) => a.t - b.t);
  }, opts);
}

export function removeFramingKeyframe(cut: Cut, id: string, t: number, opts: EditOptions = {}): Cut {
  return updateItem<VideoItem>(cut, id, (it) => {
    it.framing = it.framing.filter((k) => Math.abs(k.t - t) >= 1 / 60);
  }, opts);
}

// ── Snapping ────────────────────────────────────────────────────────────────

export function snapPoints(cut: Cut, exclude: Set<string>, extra: number[] = []): number[] {
  const pts = new Set<number>([0, ...extra]);
  for (const tr of cut.tracks) for (const it of tr.items) {
    if (exclude.has(it.id)) continue;
    pts.add(it.start);
    pts.add(itemEnd(it));
  }
  for (const m of cut.markers) pts.add(m.t);
  return [...pts].sort((a, b) => a - b);
}

export function snap(t: number, points: number[], threshold: number): {t: number; snappedTo: number | null} {
  let best: number | null = null;
  let bestD = threshold;
  for (const p of points) {
    const dist = Math.abs(p - t);
    if (dist <= bestD) { bestD = dist; best = p; }
  }
  return best === null ? {t, snappedTo: null} : {t: best, snappedTo: best};
}

/** Gaps on a track (e.g. black frames on the main video track). */
export function trackGaps(track: Track, until: number): {start: number; end: number}[] {
  const gaps: {start: number; end: number}[] = [];
  let cursor = 0;
  for (const it of [...track.items].sort((a, b) => a.start - b.start)) {
    if (it.start > cursor + 0.02) gaps.push({start: cursor, end: it.start});
    cursor = Math.max(cursor, itemEnd(it));
  }
  if (until > cursor + 0.02) gaps.push({start: cursor, end: until});
  return gaps;
}

/** Map a source time of an asset to timeline time via the items on a track. */
export function sourceToTimeline(track: Track, assetId: string, srcT: number): number | null {
  for (const it of track.items) {
    if (it.type !== 'video' || it.assetId !== assetId) continue;
    const srcEnd = it.in + it.duration * it.speed;
    if (srcT >= it.in - EPS && srcT < srcEnd + EPS) return it.start + (srcT - it.in) / it.speed;
  }
  return null;
}

/** Map a timeline time to the item and source time beneath it on a track. */
export function timelineToSource(track: Track, t: number): {item: TimelineItem; srcT: number | null} | null {
  for (const it of track.items) {
    if (t >= it.start && t < itemEnd(it)) {
      if (it.type === 'video') return {item: it, srcT: it.in + (t - it.start) * it.speed};
      if (it.type === 'audio') return {item: it, srcT: it.in + (t - it.start)};
      return {item: it, srcT: null};
    }
  }
  return null;
}
