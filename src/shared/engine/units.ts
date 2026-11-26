// Speech units, retake grouping, scoring and active-speaker framing.
import type {Asset, FaceSample, Framing, Keyframe, RawAnalysis, TranscriptWord} from '../types';
import {isFiller, normalizeWord} from '../captions';

export interface EngineFootage {asset: Asset; analysis: RawAnalysis | null}

export interface UnitWord extends TranscriptWord {i: number}

export interface Unit {
  key: string;
  assetId: string;
  start: number;
  end: number;
  words: UnitWord[];
  text: string;
  order: number; // global chronological order
  group: string;
  take: number;
  takes: number;
  energy: number; // dB relative to asset median
  conf: number;
  fluency: number;
  completeness: number;
  takeScore: number;
  hookScore: number;
  score: number;
  reasons: string[];
  hasSpeech: boolean;
  motion: number;
}

const STOP = new Set('a an the and or but so to of in on at for with is are was were be been it this that i you he she we they me my your our their his her its just like really very um uh oh okay ok yeah well do did does not no yes what if then than as from by up out about into over all can could would should will gonna wanna get got have has had there here'.split(' '));
const STRONG = /\b(never|always|secret|mistake|truth|worst|best|nobody|everyone|stop|why|how|nightmare|freaked|awesome|crazy|insane|love|hate|done|jerk|death|chased|finally|actually|wrong|right now|wait|look out|seriously|honestly)\b/i;

export function tokens(text: string): string[] {
  return text.toLowerCase().split(/\s+/).map(normalizeWord).filter((t) => t && !STOP.has(t));
}

function lcs(a: string[], b: string[]): number {
  const dp = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

export function similarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const common = lcs(ta, tb);
  const dice = (2 * common) / (ta.length + tb.length);
  // A cut-off delivery ("You have your robotics and I...") is contained in the full line.
  const shorter = ta.length <= tb.length ? a : b;
  const containment = common / Math.min(ta.length, tb.length);
  const fragment = !/[.?!]$/.test(shorter.trim()) || /\.\.\.$|…$/.test(shorter.trim());
  // Full-line matches need ≥2 content words on both sides ("Look out!" ≠ "Look, we have to…").
  const diceOk = Math.min(ta.length, tb.length) >= 2 ? dice : 0;
  return Math.max(diceOk, fragment ? containment * 0.7 : 0);
}

/**
 * Face detectors give per-frame boxes; the worker's tracker can fragment IDs.
 * Re-identify people by horizontal position (people in dialogue / interviews
 * keep their side of frame), producing stable track ids 0..k-1 left→right.
 */
export function stabilizeFaceTracks(an: RawAnalysis): RawAnalysis {
  const counts = an.faces.map((f) => f.faces.length).filter((c) => c > 0).sort((x, y) => x - y);
  if (!counts.length) return an;
  const k = Math.max(1, Math.min(4, counts[Math.floor(counts.length * 0.6)]));
  const xs = an.faces.flatMap((f) => f.faces.map((b) => b.x + b.w / 2)).sort((x, y) => x - y);
  let centers = Array.from({length: k}, (_, i) => xs[Math.floor(((i + 0.5) / k) * xs.length)]);
  for (let iter = 0; iter < 12; iter++) {
    const acc = centers.map(() => ({s: 0, n: 0}));
    for (const x of xs) {
      let j = 0;
      for (let c = 1; c < k; c++) if (Math.abs(x - centers[c]) < Math.abs(x - centers[j])) j = c;
      acc[j].s += x; acc[j].n++;
    }
    centers = centers.map((c, i) => (acc[i].n ? acc[i].s / acc[i].n : c));
  }
  const order = centers.map((c, i) => ({c, i})).sort((x, y) => x.c - y.c).map((o) => o.i);
  const rank = new Map(order.map((idx, r) => [idx, r]));
  return {
    ...an,
    faces: an.faces.map((f) => ({
      t: f.t,
      faces: f.faces.map((b) => {
        const x = b.x + b.w / 2;
        let j = 0;
        for (let c = 1; c < k; c++) if (Math.abs(x - centers[c]) < Math.abs(x - centers[j])) j = c;
        return {...b, track: rank.get(j)!};
      }),
    })),
  };
}

function rmsAt(an: RawAnalysis | null, a: number, b: number): number {
  const r = an?.audio?.rmsDb;
  if (!r?.length) return 0;
  const seg = r.slice(Math.floor(a * 10), Math.max(Math.floor(a * 10) + 1, Math.ceil(b * 10)));
  const med = [...r].sort((x, y) => x - y)[r.length >> 1];
  const m = seg.reduce((s, x) => s + x, 0) / Math.max(1, seg.length);
  return m - med;
}

function motionAt(an: RawAnalysis | null, a: number, b: number): number {
  if (!an?.series?.t?.length) return 0;
  const {t, motion} = an.series;
  let s = 0, c = 0;
  for (let i = 0; i < t.length; i++) if (t[i] >= a && t[i] < b) { s += motion[i]; c++; }
  return c ? s / c : 0;
}

/** Split transcripts into sentence-like units; footage without speech becomes visual windows. */
export function buildUnits(footage: EngineFootage[]): Unit[] {
  const units: Unit[] = [];
  for (const {asset, analysis} of footage) {
    const words = analysis?.transcript?.words ?? [];
    if (words.length >= 3) {
      let cur: UnitWord[] = [];
      const flush = () => {
        if (!cur.length) return;
        const start = Math.max(0, cur[0].start - 0.06);
        const end = Math.min(asset.duration, cur[cur.length - 1].end + 0.12);
        const text = cur.map((w) => w.w).join(' ').replace(/\s+([,.?!])/g, '$1');
        units.push(blankUnit(asset.id, start, end, cur, text, analysis));
        cur = [];
      };
      words.forEach((w, i) => {
        const prev = cur[cur.length - 1];
        if (prev) {
          const gap = w.start - prev.end;
          // An unfinished thought ("Look," / "You") bridges a longer pause instead of becoming a fragment.
          const unfinished = /[,;:\-–—]$/.test(prev.w) || (!/[.?!]$/.test(prev.w) && cur.length < 3);
          if (/[.?!]$/.test(prev.w) || gap > (unfinished ? 1.8 : 0.8) || cur.length >= 28) flush();
        }
        cur.push({...w, i});
      });
      flush();
    } else if (analysis) {
      // visual windows (gaming / event footage without speech)
      for (const s of analysis.shots) {
        const len = s.end - s.start;
        const n = Math.max(1, Math.round(len / 2.5));
        for (let k = 0; k < n; k++) {
          const a = s.start + (len / n) * k;
          const b = s.start + (len / n) * (k + 1);
          if (b - a < 0.4) continue;
          units.push(blankUnit(asset.id, a, b, [], '', analysis));
        }
      }
    }
  }
  units.forEach((u, i) => (u.order = i));
  groupRetakes(units);
  scoreUnits(units);
  return units;
}

function blankUnit(assetId: string, start: number, end: number, words: UnitWord[], text: string, an: RawAnalysis | null): Unit {
  const conf = words.length ? words.reduce((s, w) => s + w.p, 0) / words.length : 0.5;
  let disfl = 0;
  for (let i = 0; i < words.length; i++) {
    if (isFiller(words[i].w)) disfl++;
    else if (i > 0 && normalizeWord(words[i].w) === normalizeWord(words[i - 1].w)) disfl++;
  }
  return {
    key: `${assetId}@${start.toFixed(2)}`, assetId, start, end, words, text, order: 0, group: '', take: 0, takes: 1,
    energy: rmsAt(an, start, end), conf, fluency: words.length ? 1 - disfl / words.length : 1, completeness: 1,
    takeScore: 0, hookScore: 0, score: 0, reasons: [], hasSpeech: words.length > 0, motion: motionAt(an, start, end),
  };
}

/** Group repeated deliveries of the same line (retakes) and rank takes. */
export function groupRetakes(units: Unit[]) {
  const groups: {id: string; rep: Unit; members: Unit[]}[] = [];
  for (const u of units) {
    if (!u.hasSpeech || tokens(u.text).length < 1) {
      groups.push({id: `g${groups.length}`, rep: u, members: [u]});
      continue;
    }
    let best: (typeof groups)[number] | null = null;
    let bestSim = 0.5;
    for (const g of groups) {
      if (!g.rep.hasSpeech || g.members.some((m) => m.order === u.order - 1)) continue; // adjacent sentences aren't retakes
      const sim = Math.max(...g.members.map((m) => similarity(m.text, u.text)));
      if (sim >= bestSim) { best = g; bestSim = sim; }
    }
    if (best) best.members.push(u);
    else groups.push({id: `g${groups.length}`, rep: u, members: [u]});
  }
  for (const g of groups) {
    const maxWords = Math.max(...g.members.map((m) => tokens(m.text).length), 1);
    const energies = g.members.map((m) => m.energy);
    const eMin = Math.min(...energies);
    const eMax = Math.max(...energies);
    for (const m of g.members) {
      m.group = g.id;
      m.takes = g.members.length;
      m.completeness = tokens(m.text).length / maxWords;
      const eNorm = eMax - eMin > 0.5 ? (m.energy - eMin) / (eMax - eMin) : 0.5;
      m.takeScore = 0.35 * m.conf + 0.25 * m.fluency + 0.2 * eNorm + 0.2 * m.completeness;
    }
    const ranked = [...g.members].sort((a, b) => b.takeScore - a.takeScore);
    ranked.forEach((m, i) => (m.take = i)); // take 0 = best
  }
}

export function scoreUnits(units: Unit[]) {
  const energies = units.map((u) => u.energy);
  const eMean = energies.reduce((a, b) => a + b, 0) / Math.max(1, energies.length);
  for (const u of units) {
    const reasons: string[] = [];
    let s = 0;
    if (u.hasSpeech) {
      const t = u.text.trim();
      const n = tokens(t).length;
      if (/\?$/.test(t)) { s += 1.4; reasons.push('asks a question'); }
      if (/!$/.test(t)) { s += 0.7; reasons.push('exclamation'); }
      if (/\byou\b|\byour\b/i.test(t)) { s += 0.6; reasons.push('addresses "you"'); }
      if (/\b\d+\b/.test(t)) { s += 0.6; reasons.push('specific number'); }
      if (STRONG.test(t)) { s += 1.0; reasons.push(`charged word (“${t.match(STRONG)?.[0]}”)`); }
      if (n >= 3 && n <= 14) { s += 0.6; reasons.push('punchy length'); }
      else if (n > 22) s -= 0.6;
      if (/^(so|and|um|uh|but|okay)\b/i.test(t)) s -= 0.5;
      s += 0.8 * (u.conf - 0.6);
    } else {
      s += u.motion * 25;
      if (u.motion > 0.04) reasons.push('high on-screen motion');
    }
    const e = u.energy - eMean;
    s += Math.max(-1, Math.min(1.5, e / 4));
    if (e > 2) reasons.push(`+${e.toFixed(1)} dB above average energy`);
    u.hookScore = s;
    u.score = s + (u.hasSpeech ? u.takeScore : 0);
    u.reasons = reasons;
  }
}

/** One best take per line group, in story order. */
export function bestTakes(units: Unit[]): Unit[] {
  const seen = new Map<string, Unit>();
  for (const u of units) {
    // skip contentless fragments ("You", "So,") — but keep exclamations like "Oh, no!"
    if (u.hasSpeech && tokens(u.text).length === 0 && !/[!?]$/.test(u.text.trim())) continue;
    if (u.take === 0 && !seen.has(u.group)) seen.set(u.group, u);
  }
  // story order = first appearance of the group
  const firstOrder = new Map<string, number>();
  for (const u of units) if (!firstOrder.has(u.group)) firstOrder.set(u.group, u.order);
  return [...seen.values()].sort((a, b) => (firstOrder.get(a.group)! - firstOrder.get(b.group)!));
}

// ── Pieces: tightened sub-segments of a unit ────────────────────────────────

export interface Piece {assetId: string; srcStart: number; srcEnd: number; unit: Unit; speaker: number | null}

export function tighten(u: Unit, maxGap: number, removeFillers: boolean): Piece[] {
  if (!u.words.length) return [{assetId: u.assetId, srcStart: u.start, srcEnd: u.end, unit: u, speaker: null}];
  const pieces: Piece[] = [];
  let start = u.start;
  let prev: UnitWord | null = null;
  const words = u.words;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const filler = removeFillers && isFiller(w.w) && w.end - w.start >= 0.12;
    if (filler) {
      if (prev) pieces.push({assetId: u.assetId, srcStart: start, srcEnd: prev.end + 0.05, unit: u, speaker: null});
      const next = words[i + 1];
      start = next ? Math.max(w.end, next.start - 0.05) : w.end;
      prev = null;
      continue;
    }
    if (prev && w.start - prev.end > maxGap) {
      pieces.push({assetId: u.assetId, srcStart: start, srcEnd: prev.end + 0.12, unit: u, speaker: null});
      start = w.start - 0.06;
    }
    prev = w;
  }
  if (prev) pieces.push({assetId: u.assetId, srcStart: start, srcEnd: Math.min(u.end, prev.end + 0.14), unit: u, speaker: null});
  // merge slivers
  const out: Piece[] = [];
  for (const p of pieces) {
    if (p.srcEnd - p.srcStart <= 0.05) continue;
    const last = out[out.length - 1];
    if (last && (p.srcEnd - p.srcStart < 0.3 || p.srcStart - last.srcEnd < 0.04)) last.srcEnd = Math.max(last.srcEnd, p.srcEnd);
    else out.push({...p});
  }
  return out;
}

// ── Active speaker ──────────────────────────────────────────────────────────

/** Per-sample active face track (smoothed mouth/head activity × face size). */
export function speakerTimeline(faces: FaceSample[]): {t: number; track: number | null}[] {
  if (!faces.length) return [];
  const tracks = new Set<number>();
  for (const f of faces) for (const b of f.faces as (FaceSample['faces'][number] & {track?: number})[]) tracks.add(b.track ?? 0);
  const ids = [...tracks];
  const raw = faces.map((f) => {
    const m = new Map<number, number>();
    for (const b of f.faces as (FaceSample['faces'][number] & {track?: number})[]) m.set(b.track ?? 0, b.activity * (0.6 + Math.sqrt(b.w * b.h) * 2));
    return m;
  });
  const win = 4; // ±0.8 s at 5 fps
  const out: {t: number; track: number | null}[] = [];
  let current: number | null = null;
  for (let i = 0; i < faces.length; i++) {
    const scores = ids.map((id) => {
      let s = 0;
      for (let k = Math.max(0, i - win); k <= Math.min(faces.length - 1, i + win); k++) s += raw[k].get(id) ?? 0;
      return {id, s};
    }).sort((a, b) => b.s - a.s);
    const top = scores[0];
    const second = scores[1];
    if (top && top.s > 0 && (!second || top.s > second.s * 1.35)) current = top.id;
    else if (current === null && top) current = top.id;
    out.push({t: faces[i].t, track: current});
  }
  return out;
}

/** Split a piece where the active speaker changes for ≥ minHold seconds. */
export function splitBySpeaker(p: Piece, timeline: {t: number; track: number | null}[], minHold = 1.1): Piece[] {
  const inside = timeline.filter((s) => s.t >= p.srcStart && s.t < p.srcEnd);
  if (inside.length < 3) return [{...p, speaker: inside[0]?.track ?? null}];
  const runs: {start: number; track: number | null}[] = [];
  for (const s of inside) {
    if (!runs.length || runs[runs.length - 1].track !== s.track) runs.push({start: s.t, track: s.track});
  }
  // drop short runs
  const kept = runs.filter((r, i) => {
    const end = runs[i + 1]?.start ?? p.srcEnd;
    return i === 0 || end - r.start >= minHold;
  });
  const merged: typeof kept = [];
  for (const r of kept) if (!merged.length || merged[merged.length - 1].track !== r.track) merged.push(r);
  if (merged.length <= 1) return [{...p, speaker: merged[0]?.track ?? null}];
  // snap boundaries to the nearest word gap
  const words = p.unit.words;
  const out: Piece[] = [];
  let start = p.srcStart;
  for (let i = 1; i < merged.length; i++) {
    let cutAt = merged[i].start;
    let best = Infinity;
    for (let k = 1; k < words.length; k++) {
      const gapMid = (words[k - 1].end + words[k].start) / 2;
      const d = Math.abs(gapMid - cutAt);
      if (d < best && gapMid > start + 0.4 && gapMid < p.srcEnd - 0.4) { best = d; cutAt = gapMid; }
    }
    if (cutAt - start < 0.4) continue;
    out.push({...p, srcStart: start, srcEnd: cutAt, speaker: merged[i - 1].track});
    start = cutAt;
  }
  if (p.srcEnd - start < 0.6 && out.length) out[out.length - 1].srcEnd = p.srcEnd; // never leave a sliver
  else out.push({...p, srcStart: start, srcEnd: p.srcEnd, speaker: merged[merged.length - 1].track});
  return out;
}

/**
 * Framing keyframes (focus point + zoom) that keep the subject in shot when the
 * canvas aspect differs from the source. Calm by design: a dead-zone prevents
 * jitter, and moves are eased.
 */
export function framingFor(an: RawAnalysis | null, srcStart: number, srcEnd: number, canvasAspect: number, speaker: number | null, zoom: number, itemDuration: number, speed = 1): Keyframe<Framing>[] {
  const fallback = [{t: 0, value: {x: 0.5, y: 0.45, zoom}, ease: 'ease' as const}];
  if (!an || !an.width) return fallback;
  const srcAspect = an.width / an.height;
  const samples = an.faces.filter((f) => f.t >= srcStart && f.t < srcEnd);
  type FB = FaceSample['faces'][number] & {track?: number};
  const pick = (f: FaceSample): FB | null => {
    const fs = f.faces as FB[];
    if (!fs.length) return null;
    if (speaker !== null) {
      const m = fs.find((b) => (b.track ?? 0) === speaker);
      if (m) return m;
    }
    return [...fs].sort((a, b) => b.w * b.h - a.w * a.h)[0];
  };
  const pts = samples.map((f) => ({t: f.t, b: pick(f), all: f.faces as FB[]})).filter((p) => p.b) as {t: number; b: FB; all: FB[]}[];
  if (!pts.length) return fallback;
  const visibleW = Math.min(1, canvasAspect / srcAspect) / zoom; // fraction of source width visible
  const visibleH = Math.min(1, srcAspect / canvasAspect) / zoom;
  const cx = (p: {b: FB}) => p.b.x + p.b.w / 2;
  const cy = (p: {b: FB}) => p.b.y + p.b.h / 2;
  // two-shot: if all faces fit comfortably, frame the group instead of one person
  const groupFit = (p: {all: FB[]}) => {
    const minX = Math.min(...p.all.map((b) => b.x));
    const maxX = Math.max(...p.all.map((b) => b.x + b.w));
    return maxX - minX < visibleW * 0.82 ? (minX + maxX) / 2 : null;
  };
  const toFocus = (p: {b: FB; all: FB[]}): Framing => {
    const g = speaker === null ? groupFit(p) : null;
    const x = g ?? cx(p);
    // place eyes around 40% from the top of the visible frame
    const y = cy(p) + (0.5 - 0.4) * visibleH - p.b.h * 0.08;
    return {x: clampFocus(x, visibleW), y: clampFocus(y, visibleH), zoom};
  };
  // smooth with a moving median, then emit keyframes only on meaningful moves
  const raw = pts.map(toFocus);
  const med = (arr: number[]) => [...arr].sort((a, b) => a - b)[arr.length >> 1];
  const smooth = raw.map((_, i) => {
    const w = raw.slice(Math.max(0, i - 3), i + 4);
    return {x: med(w.map((v) => v.x)), y: med(w.map((v) => v.y)), zoom};
  });
  const kfs: Keyframe<Framing>[] = [{t: 0, value: smooth[0], ease: 'ease'}];
  let last = smooth[0];
  const dead = visibleW * 0.18;
  for (let i = 1; i < smooth.length; i++) {
    const v = smooth[i];
    if (Math.abs(v.x - last.x) > dead || Math.abs(v.y - last.y) > visibleH * 0.2) {
      const t = (pts[i].t - srcStart) / speed;
      if (t - kfs[kfs.length - 1].t >= 0.8 && t < itemDuration) {
        kfs.push({t, value: v, ease: 'ease'});
        last = v;
      }
    }
  }
  return kfs;
}

function clampFocus(v: number, visible: number): number {
  const half = Math.min(0.5, visible / 2);
  return Math.max(half, Math.min(1 - half, v));
}
