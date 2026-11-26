// Captions are DERIVED: each word stays linked to its source asset time, and its
// timeline position is computed from the clips on the caption source track.
// Trim, move, split or reorder clips and the captions follow automatically.
import {FILLER_WORDS} from './presets';
import type {CaptionStyle, Cut, TimelineWord, Transcript} from './types';
import {mainVideoTrack} from './timeline';

export const wordId = (assetId: string, index: number) => `${assetId}:${index}`;

export function normalizeWord(w: string): string {
  return w.toLowerCase().replace(/[^a-z0-9']/g, '');
}

export function isFiller(w: string): boolean {
  return FILLER_WORDS.has(normalizeWord(w));
}

export function deriveWords(cut: Cut, transcripts: Record<string, Transcript | null | undefined>): TimelineWord[] {
  const track = mainVideoTrack(cut);
  if (!track) return [];
  const out: TimelineWord[] = [];
  for (const it of track.items) {
    if (it.type !== 'video' || it.muted) continue;
    const tr = transcripts[it.assetId];
    if (!tr) continue;
    const srcStart = it.in;
    const srcEnd = it.in + it.duration * it.speed;
    tr.words.forEach((w, i) => {
      const mid = (w.start + w.end) / 2;
      if (mid < srcStart || mid >= srcEnd) return;
      const id = wordId(it.assetId, i);
      const ov = cut.captions.overrides[id] ?? {};
      if (ov.hidden) return;
      const text = (ov.text ?? w.w).trim();
      if (!text) return;
      if (cut.captions.removeFillers && isFiller(text)) return;
      out.push({
        id,
        text,
        start: it.start + (Math.max(w.start, srcStart) - srcStart) / it.speed,
        end: it.start + (Math.min(w.end, srcEnd) - srcStart) / it.speed,
        emphasis: !!ov.emphasis,
        breakAfter: !!ov.breakAfter,
      });
    });
  }
  out.sort((a, b) => a.start - b.start);
  for (let i = 0; i < out.length - 1; i++) out[i].end = Math.min(out[i].end, out[i + 1].start);
  return out;
}

export interface CaptionGroup {
  id: string;
  words: TimelineWord[];
  start: number;
  end: number;
}

/** Break words into readable caption groups: by word count, characters, pauses and punctuation. */
export function groupWords(words: TimelineWord[], style: Pick<CaptionStyle, 'maxWords' | 'maxChars'>): CaptionGroup[] {
  const groups: CaptionGroup[] = [];
  let cur: TimelineWord[] = [];
  const flush = () => {
    if (!cur.length) return;
    groups.push({id: cur[0].id, words: cur, start: cur[0].start, end: cur[cur.length - 1].end});
    cur = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const prev = cur[cur.length - 1];
    if (prev) {
      const chars = cur.reduce((n, x) => n + x.text.length + 1, 0) + w.text.length;
      const gap = w.start - prev.end;
      const prevEndsSentence = /[.?!…]$/.test(prev.text);
      const prevComma = /[,;:—]$/.test(prev.text) && cur.length >= 2;
      if (cur.length >= style.maxWords || chars > style.maxChars || gap > 0.6 || prevEndsSentence || prevComma || prev.breakAfter) flush();
    }
    cur.push(w);
  }
  flush();
  // Hold each group on screen briefly after its last word (never overlapping the next).
  for (let i = 0; i < groups.length; i++) {
    const next = groups[i + 1];
    const hold = Math.max(groups[i].end, groups[i].start + 0.45);
    groups[i].end = next ? Math.min(next.start, hold + 0.35) : hold + 0.35;
  }
  return groups;
}

export function activeGroupAt(groups: CaptionGroup[], t: number): CaptionGroup | null {
  // binary search over sorted groups
  let lo = 0;
  let hi = groups.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const g = groups[mid];
    if (t < g.start) hi = mid - 1;
    else if (t >= g.end) lo = mid + 1;
    else return g;
  }
  return null;
}

/** Plain SRT for platforms and NLEs. */
export function toSrt(groups: CaptionGroup[]): string {
  const ts = (t: number) => {
    const ms = Math.max(0, Math.round(t * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    const r = ms % 1000;
    const p = (n: number, l = 2) => String(n).padStart(l, '0');
    return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
  };
  return groups.map((g, i) => `${i + 1}\n${ts(g.start)} --> ${ts(g.end)}\n${g.words.map((w) => w.text).join(' ')}\n`).join('\n');
}
