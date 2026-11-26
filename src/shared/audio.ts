// Audio envelopes shared by preview and render (fades, ducking, dB → gain).
import type {TimelineWord} from './types';

export const dbToGain = (db: number) => Math.pow(10, db / 20);
export const gainToDb = (g: number) => (g <= 0 ? -Infinity : 20 * Math.log10(g));

/** 0..1 multiplier for a clip-local time with linear-in-dB-ish (equal power) fades. */
export function fadeGain(local: number, duration: number, fadeIn: number, fadeOut: number): number {
  let g = 1;
  if (fadeIn > 0 && local < fadeIn) g *= Math.sin((Math.max(0, local) / fadeIn) * (Math.PI / 2));
  const remain = duration - local;
  if (fadeOut > 0 && remain < fadeOut) g *= Math.sin((Math.max(0, remain) / fadeOut) * (Math.PI / 2));
  return Math.max(0, Math.min(1, g));
}

export interface Interval {start: number; end: number}

/** Merge spoken words into speech intervals (bridging short pauses). */
export function speechIntervals(words: TimelineWord[], bridge = 0.35): Interval[] {
  const out: Interval[] = [];
  for (const w of words) {
    const last = out[out.length - 1];
    if (last && w.start - last.end <= bridge) last.end = Math.max(last.end, w.end);
    else out.push({start: w.start, end: w.end});
  }
  return out;
}

/**
 * Ducking depth in dB (≤ 0) at time t: full `duckDb` inside speech, with smooth
 * attack before and release after each interval — a sidechain-style envelope
 * computed ahead of time, so preview and render agree exactly.
 */
export function duckDbAt(t: number, intervals: Interval[], duckDb: number, attack = 0.12, release = 0.45): number {
  let amount = 0; // 0..1
  for (const iv of intervals) {
    if (t < iv.start - attack) break;
    if (t >= iv.start && t <= iv.end) return duckDb;
    if (t < iv.start) amount = Math.max(amount, 1 - (iv.start - t) / attack);
    else if (t > iv.end && t < iv.end + release) amount = Math.max(amount, 1 - (t - iv.end) / release);
  }
  const s = amount * amount * (3 - 2 * amount); // smoothstep
  return duckDb * s;
}
