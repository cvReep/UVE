// Heuristic creative writing: hook titles, post copy, hashtags, posting-time
// guidance. Everything here is labelled `heuristic`; the Claude provider can
// replace it with `model` suggestions when an API key is configured.
import type {Brief, Platform, TimelineWord} from '../types';
import {tokens} from './units';

const STRONG = /\b(never|always|secret|mistake|truth|worst|best|nobody|everyone|stop|nightmares?|freaked|awesome|crazy|love|hate|done|finally|wrong|robot\w*|space|passion\w*|death|chased|jerk)\b/i;

export function keywords(text: string, k = 8): string[] {
  const counts = new Map<string, number>();
  for (const t of tokens(text)) {
    if (t.length < 4) continue;
    counts.set(t, (counts.get(t) ?? 0) + (STRONG.test(t) ? 2 : 1));
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([w]) => w);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Condense a spoken line into a 3–7 word on-screen hook title. */
export function hookTitleFrom(line: string, brief?: Partial<Brief>): string {
  if (brief?.title?.trim()) return brief.title.trim();
  const clean = line.replace(/\b(um|uh|you know|like|just|oh|okay|so)\b,?\s*/gi, '').replace(/\s+/g, ' ').trim();
  const words = clean.split(' ');
  if (words.length <= 7) return cap(clean.replace(/[.,]$/, ''));
  // find the clause containing the strongest word
  const clauses = clean.split(/(?<=[,.;?!])\s+|\s+(?=but |because |and then )/i).map((c) => c.trim()).filter(Boolean);
  const scored = clauses.map((c) => ({c, s: (STRONG.test(c) ? 2 : 0) + (/\?/.test(c) ? 1 : 0) - Math.abs(c.split(' ').length - 5) * 0.2}));
  const best = scored.sort((a, b) => b.s - a.s)[0]?.c ?? clean;
  const bw = best.replace(/[.!?,;]+$/, '').split(' ');
  const isQuestion = /\?$/.test(best) || /^(why|how|what|who|when|where|did|do|does|is|are|can|could|would|should)\b/i.test(best);
  if (bw.length <= 7) return cap(bw.join(' ')) + (isQuestion ? '?' : '');
  // Choose the most charged 4–7 word window, anchored at the clause start or end (reads as a phrase).
  const WEAK = /^(and|but|so|the|a|an|to|of|that|just|you're|i'm|it's|is|are)$/i;
  let bestWin = bw.slice(0, 7);
  let bestScore = -Infinity;
  for (let len = 4; len <= 7; len++) {
    for (const win of [bw.slice(0, len), bw.slice(-len)]) {
      const strong = win.filter((w) => STRONG.test(w)).length;
      const score = strong * 2 + tokens(win.join(' ')).length * 0.6 - len * 0.25 - (WEAK.test(win[0]) ? 1.2 : 0) - (/^why$/i.test(win[0]) ? 0.5 : 0);
      if (score > bestScore) { bestScore = score; bestWin = win; }
    }
  }
  return cap(bestWin.join(' ')) + (isQuestion ? '?' : '');
}

export function hookTitleVariants(lines: string[], brief?: Partial<Brief>, n = 3): string[] {
  const out: string[] = [];
  if (brief?.title?.trim()) out.push(brief.title.trim());
  for (const l of lines) {
    const t = hookTitleFrom(l, {});
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= n) break;
  }
  return out;
}

export interface PostCopy {
  title: string;
  description: string;
  caption: string;
  hashtags: string[];
  postingTimeSuggestion: string;
  postingTimeEvidence: string;
}

export function postCopy(platform: Platform, brief: Brief, words: TimelineWord[], hookTitle: string, measuredBestTime?: {label: string; evidence: string} | null, attribution?: string[]): PostCopy {
  const transcript = words.map((w) => w.text).join(' ');
  const kws = keywords(`${brief.title} ${brief.purpose} ${transcript}`, 10);
  const firstLine = transcript.split(/(?<=[.?!])\s/)[0] ?? '';
  const tags = [...new Set([
    ...kws.slice(0, platform === 'instagram-reels' ? 6 : 3).map((k) => `#${k.replace(/[^a-z0-9]/gi, '')}`),
    ({educational: '#explained', gaming: '#gaming', 'event-recap': '#recap', 'talking-head': '', repurpose: ''} as Record<string, string>)[brief.contentType] ?? '',
    platform === 'youtube-shorts' ? '#shorts' : '',
  ].filter((t) => t.length > 2))].slice(0, platform === 'instagram-reels' ? 8 : 5);
  const title = (hookTitle || cap(firstLine)).slice(0, platform === 'youtube' ? 90 : 70);
  const cta = brief.ctaText || (platform === 'youtube' ? 'Subscribe for more' : 'Follow for more');
  const credit = attribution?.length ? `\n\nCredits: ${attribution.join('; ')}` : '';
  const description = platform === 'youtube'
    ? `${brief.purpose || firstLine}\n\n${brief.audience ? `Made for ${brief.audience}. ` : ''}${cta}.\n\n0:00 ${title}${credit}`
    : `${firstLine}${brief.purpose ? `\n\n${brief.purpose}` : ''}\n\n${cta}.${credit}`;
  const caption = platform === 'instagram-reels'
    ? `${title}\n\n${brief.purpose || firstLine}\n\n${cta} ✦\n\n${tags.join(' ')}${credit}`
    : `${title} ${tags.join(' ')}`;
  return {
    title,
    description,
    caption,
    hashtags: tags,
    postingTimeSuggestion: measuredBestTime?.label ?? 'Test a weekday evening slot in your audience’s main time zone, then compare against your own data.',
    postingTimeEvidence: measuredBestTime?.evidence ?? 'No measured data yet — this is a general starting point, not a finding. Connect your account or import analytics; Instagram Insights (“Most active times”) and YouTube Analytics (“When your viewers are on YouTube”) show your real audience.',
  };
}
