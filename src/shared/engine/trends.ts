// Trend Lab: finds recurring components across the examples YOU added, with
// sample sizes, sources, dates and evidence. Performance claims appear only
// when measured metrics exist, and are labelled as correlation, never causation.
import type {Recipe, ReferenceFeatures, Breakdown} from '../types';
import {presetRecipes} from './recipe';
import {uid} from '../timeline';

export interface LibraryEntry {
  assetId: string;
  name: string;
  sourceUrl?: string;
  platform?: string;
  niche?: string;
  publishedAt?: string;
  addedAt: string;
  origin: string; // user-file | sample | reference
  features: ReferenceFeatures;
  stats: Breakdown['stats'];
  metrics?: {values: Record<string, number>; source: MetricSource; fetchedAt: string};
}

export type MetricSource = 'youtube-analytics' | 'instagram-insights' | 'csv-import' | 'manual';

export interface MetricRow {
  id: string;
  title?: string;
  url?: string;
  publishedAt?: string;
  platform?: string;
  niche?: string;
  values: Record<string, number>;
  source: MetricSource;
  importedAt: string;
  matchedAssetId?: string;
}

export type Component = 'opening' | 'structure' | 'captions' | 'pacing' | 'visual' | 'sound' | 'ending';

export interface Finding {
  id: string;
  dimension: string;
  component: Component;
  label: string;
  value: string;
  prevalence: {count: number; n: number};
  evidence: {assetId: string; name: string; detail: string}[];
  sources: string[];
  dateRange: string;
  niches: string[];
  measured?: {metric: string; withMean: number; withoutMean: number; nWith: number; nWithout: number; source: string; note: string};
  confidence: 'low' | 'medium' | 'high';
  confidenceReason: string;
  why: string;
  templatePatch: RecipePatch;
}

export type RecipePatch = {
  hook?: Partial<Recipe['hook']>;
  captions?: Partial<Recipe['captions']>;
  typography?: Partial<Recipe['typography']>;
  pacing?: Partial<Recipe['pacing']>;
  audio?: Partial<Recipe['audio']>;
  ending?: Partial<Recipe['ending']>;
  color?: Partial<Recipe['color']>;
  format?: Partial<Recipe['format']>;
};

interface Dim {
  key: string;
  component: Component;
  label: string;
  get: (f: ReferenceFeatures, s: Breakdown['stats']) => string;
  why: (v: string) => string;
  patch: (v: string, entries: LibraryEntry[]) => RecipePatch;
  detail: (e: LibraryEntry) => string;
}

const bucketFirstCut = (t: number | null) => (t === null ? 'no cut in 3 s' : t < 1 ? '< 1 s' : t < 2 ? '1–2 s' : t <= 3 ? '2–3 s' : 'no cut in 3 s');
const bucketCpm = (c: number) => (c < 10 ? 'slow (< 10 cuts/min)' : c < 25 ? 'moderate (10–25 cuts/min)' : c < 45 ? 'fast (25–45 cuts/min)' : 'very fast (45+ cuts/min)');

const DIMS: Dim[] = [
  {key: 'hookType', component: 'opening', label: 'Opening pattern', get: (f) => f.hookType,
    why: (v) => ({question: 'Questions open a loop the viewer wants closed.', 'text-card': 'A text card states the premise for sound-off viewers immediately.', imperative: 'A direct command creates urgency and addresses the viewer.', exclamation: 'Starting at peak emotion skips the warm-up.', 'bold-claim': 'A strong claim sets up tension the video resolves.', face: 'A face up front signals a person is about to speak.', number: 'A number promises a structured payoff.'} as Record<string, string>)[v] ?? 'A consistent opening move across examples suggests the audience expects it.',
    patch: (v) => ({hook: {visual: v === 'text-card' ? 'text-card' : v === 'question' ? 'question' : v === 'face' ? 'face-close-up' : 'cold-open', textOnScreen: v === 'text-card' ? true : undefined}}),
    detail: (e) => `opens with ${e.features.hookType}`},
  {key: 'textInHook', component: 'opening', label: 'Text on screen in the first shot', get: (f) => (f.textInHook ? 'yes' : 'no'),
    why: (v) => (v === 'yes' ? 'On-screen text lets the premise land without sound — most feeds autoplay muted.' : 'These examples hook with image and sound rather than text.'),
    patch: (v) => ({hook: {textOnScreen: v === 'yes'}}), detail: (e) => (e.features.textInHook ? 'text in opening shot' : 'no opening text')},
  {key: 'firstCut', component: 'pacing', label: 'First cut', get: (f) => bucketFirstCut(f.firstCutAt),
    why: (v) => (v.startsWith('<') || v.startsWith('1') ? 'An early first cut signals pace before the scroll decision.' : 'Holding the opening shot lets a strong image or line do the work.'),
    patch: (v) => ({hook: {firstCutBy: v === '< 1 s' ? 0.9 : v === '1–2 s' ? 1.8 : v === '2–3 s' ? 2.8 : 3}}), detail: (e) => `first cut ${e.features.firstCutAt === null ? 'none' : `${e.features.firstCutAt.toFixed(1)} s`}`},
  {key: 'cutsPerMinute', component: 'pacing', label: 'Cutting rate', get: (f) => bucketCpm(f.cutsPerMinute),
    why: (v) => (v.startsWith('fast') || v.startsWith('very') ? 'Frequent cuts keep visual novelty high; every shot must earn its place.' : 'Slower cutting lets performance and argument carry attention.'),
    patch: (_v, es) => ({pacing: {targetShotLen: +(es.reduce((s, e) => s + e.features.avgShotLen, 0) / Math.max(1, es.length)).toFixed(1)}}), detail: (e) => `${e.features.cutsPerMinute} cuts/min`},
  {key: 'captionPosition', component: 'captions', label: 'On-screen text position', get: (f) => f.captionPosition,
    why: (v) => (v === 'middle' ? 'Centre-frame text sits where the eye already is, clear of platform UI.' : v === 'bottom' ? 'Lower text follows subtitle convention but competes with platform UI on vertical video.' : v === 'top' ? 'Top text works as a persistent headline.' : 'No on-screen text detected.'),
    patch: (v) => ({captions: {position: v === 'middle' ? 'center' : v === 'top' ? 'upper' : 'lower'}}), detail: (e) => `text ${e.features.captionPosition}`},
  {key: 'textCase', component: 'captions', label: 'Type case', get: (f) => f.textCase,
    why: (v) => (v === 'upper' ? 'All-caps reads as a headline; keep it to a few words per card.' : 'Mixed case reads faster for longer captions.'),
    patch: (v) => ({captions: {case: v === 'upper' ? 'upper' : 'sentence'}, typography: {case: v === 'upper' ? 'upper' : 'sentence'}}), detail: (e) => e.features.textCase},
  {key: 'speechLed', component: 'structure', label: 'Driver', get: (f) => (f.speechLed ? 'speech-led' : 'visual / music-led'),
    why: (v) => (v === 'speech-led' ? 'The message is carried by voice; captions and audio clarity matter most.' : 'Image and music carry the piece; rhythm and on-screen text matter most.'),
    patch: (v) => ({captions: {enabled: v === 'speech-led'}}), detail: (e) => (e.features.speechLed ? 'speech-led' : 'visual-led')},
  {key: 'musicPresent', component: 'sound', label: 'Music bed', get: (f) => (f.musicPresent ? `music (${f.tempoBucket})` : 'no clear music'),
    why: (v) => (v.startsWith('music') ? 'A music bed sets energy and smooths edits; tempo shapes perceived pace.' : 'Voice-only audio feels more direct and personal.'),
    patch: (v) => ({audio: {music: v.startsWith('music'), musicMood: v.includes('120+') ? 'driving' : v.includes('90–120') ? 'calm-pulse' : 'warm-lofi'}}), detail: (e) => (e.features.musicPresent ? `music ${e.features.tempoBucket}` : 'no music')},
  {key: 'cutsOnBeat', component: 'sound', label: 'Cuts on the beat', get: (f) => (f.musicPresent ? (f.cutsOnBeat ? 'on beat' : 'not beat-synced') : 'n/a'),
    why: (v) => (v === 'on beat' ? 'Beat-synced cuts make an edit feel inevitable.' : 'Cuts follow content rather than music.'),
    patch: () => ({}), detail: (e) => (e.features.cutsOnBeat ? 'cuts on beat' : 'free cutting')},
  {key: 'dominantTransition', component: 'visual', label: 'Dominant transition', get: (f) => f.dominantTransition,
    why: (v) => (v === 'cut' ? 'Hard cuts: content and rhythm over effects.' : v.includes('white') ? 'Fades through white work as rhythmic punctuation.' : v === 'dissolve' ? 'Dissolves soften time jumps and feel reflective.' : 'Consistent transition grammar across examples.'),
    patch: () => ({}), detail: (e) => e.features.dominantTransition},
  {key: 'colorMood', component: 'visual', label: 'Colour mood', get: (f) => f.colorMood.split(',').slice(0, 2).join(',').trim(),
    why: () => 'A consistent palette across examples becomes part of the format’s identity.',
    patch: (v) => ({color: {look: v.startsWith('bright') ? 'punchy' : v.includes('muted') ? 'muted-editorial' : 'clean'}}), detail: (e) => e.features.colorMood},
  {key: 'endingType', component: 'ending', label: 'Ending', get: (f) => f.endingType,
    why: (v) => ({'cta-card': 'An explicit on-screen ask converts attention into action.', 'spoken-cta': 'A spoken ask feels personal.', loop: 'Loops encourage rewatches.', 'title-card': 'A closing title card brands the piece.'} as Record<string, string>)[v] ?? 'No consistent ending device.',
    patch: (v) => ({ending: {type: v === 'loop' ? 'loop' : v === 'none' ? 'none' : 'cta-card'}}), detail: (e) => e.features.endingType},
  {key: 'durationBucket', component: 'structure', label: 'Length', get: (f) => f.durationBucket,
    why: () => 'Length sets the promise: shorter pieces need a faster payoff.',
    patch: (v) => ({format: {durationRange: v === '<15s' ? [8, 15] : v === '15–35s' ? [15, 35] : v === '35–65s' ? [35, 65] : [60, 180]}}), detail: (e) => `${e.stats.duration.toFixed(0)} s`},
];

const PRIMARY_METRICS = ['averageViewPercentage', 'completion_rate', 'ig_reels_avg_watch_time', 'averageViewDuration', 'shares', 'saved', 'views'];
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);

export function computeFindings(entries: LibraryEntry[], filter: {niche?: string; platform?: string} = {}): {findings: Finding[]; n: number; note: string} {
  const es = entries.filter((e) => (!filter.niche || e.niche === filter.niche) && (!filter.platform || e.platform === filter.platform));
  const n = es.length;
  if (n < 2) return {findings: [], n, note: n === 0 ? 'Add analyzed reference videos to the library to find patterns.' : 'Patterns need at least 2 analyzed examples — add more references.'};
  const findings: Finding[] = [];
  const dates = es.map((e) => e.publishedAt ?? e.addedAt).sort();
  const dateRange = `${dates[0].slice(0, 10)} → ${dates[dates.length - 1].slice(0, 10)}`;
  for (const d of DIMS) {
    const groups = new Map<string, LibraryEntry[]>();
    for (const e of es) {
      const v = d.get(e.features, e.stats);
      if (v === 'n/a') continue;
      groups.set(v, [...(groups.get(v) ?? []), e]);
    }
    const counted = [...groups.values()].reduce((s, g) => s + g.length, 0);
    if (counted < 2) continue;
    const [value, members] = [...groups.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    const prevalence = members.length / counted;
    if (prevalence < 0.5 || members.length < 2) continue;
    const others = es.filter((e) => !members.includes(e));
    let measured: Finding['measured'];
    for (const metric of PRIMARY_METRICS) {
      const w = members.filter((e) => e.metrics?.values[metric] !== undefined);
      const wo = others.filter((e) => e.metrics?.values[metric] !== undefined);
      if (w.length >= 3 && wo.length >= 2) {
        measured = {
          metric, withMean: +mean(w.map((e) => e.metrics!.values[metric])).toFixed(2), withoutMean: +mean(wo.map((e) => e.metrics!.values[metric])).toFixed(2), nWith: w.length, nWithout: wo.length,
          source: [...new Set([...w, ...wo].map((e) => e.metrics!.source))].join(', '),
          note: 'Correlation across your examples only — differences in topic, timing and distribution are not controlled.',
        };
        break;
      }
    }
    const confidence: Finding['confidence'] = counted >= 10 && prevalence >= 0.7 ? 'high' : counted >= 5 && prevalence >= 0.6 ? 'medium' : 'low';
    findings.push({
      id: `f_${d.key}`,
      dimension: d.key,
      component: d.component,
      label: d.label,
      value,
      prevalence: {count: members.length, n: counted},
      evidence: members.map((e) => ({assetId: e.assetId, name: e.name, detail: d.detail(e)})),
      sources: [...new Set(members.map((e) => e.sourceUrl ?? `${e.origin}: ${e.name}`))],
      dateRange,
      niches: [...new Set(members.map((e) => e.niche).filter(Boolean) as string[])],
      measured,
      confidence,
      confidenceReason: `${members.length} of ${counted} examples (${Math.round(prevalence * 100)}%). ${confidence === 'low' ? 'Small sample — treat as a hypothesis to test.' : confidence === 'medium' ? 'Consistent in a moderate sample.' : 'Consistent across a solid sample of your examples.'}${measured ? '' : ' No measured performance for this component yet.'}`,
      why: d.why(value),
      templatePatch: d.patch(value, members),
    });
  }
  findings.sort((a, b) => b.prevalence.count / b.prevalence.n - a.prevalence.count / a.prevalence.n);
  return {findings, n, note: `${n} examples · ${dateRange}. Recurring = shared by at least half of the examples with that attribute.`};
}

export function templateFromFindings(findings: Finding[], name: string, base: Recipe = presetRecipes()[0]): Recipe {
  const r: Recipe = structuredClone(base);
  r.id = uid('rcp');
  r.name = name;
  r.createdAt = r.updatedAt = new Date().toISOString();
  r.provenance = {source: findings.some((f) => f.measured) ? 'analytics' : 'reference', detail: `Template from ${findings.length} Trend Lab finding(s) on top of “${base.name}”.`};
  r.sources = [{name: base.name, kind: 'preset'}, ...findings.map((f) => ({name: `${f.label}: ${f.value} (${f.prevalence.count}/${f.prevalence.n})`, kind: 'trend-pattern' as const}))];
  r.notes = `Original template built from recurring components — not a copy of any example. ${findings.map((f) => `${f.label}: ${f.value}`).join('; ')}.`;
  for (const f of findings) {
    const p = f.templatePatch;
    if (p.hook) Object.assign(r.hook, strip(p.hook));
    if (p.captions) Object.assign(r.captions, strip(p.captions));
    if (p.typography) Object.assign(r.typography, strip(p.typography));
    if (p.pacing) Object.assign(r.pacing, strip(p.pacing));
    if (p.audio) Object.assign(r.audio, strip(p.audio));
    if (p.ending) Object.assign(r.ending, strip(p.ending));
    if (p.color) Object.assign(r.color, strip(p.color));
    if (p.format) Object.assign(r.format, strip(p.format));
  }
  return r;
}

const strip = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

// ── CSV import ───────────────────────────────────────────────────────────────

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}

const ALIASES: Record<string, string> = {
  url: 'url', link: 'url', permalink: 'url', 'video url': 'url', title: 'title', 'video title': 'title', caption: 'title',
  date: 'publishedAt', published: 'publishedAt', 'published at': 'publishedAt', 'publish time': 'publishedAt', 'video publish time': 'publishedAt',
  platform: 'platform', niche: 'niche', topic: 'niche',
  views: 'views', plays: 'views', reach: 'reach', 'average view duration': 'averageViewDuration', 'avg_view_duration': 'averageViewDuration',
  'average percentage viewed (%)': 'averageViewPercentage', 'average view percentage': 'averageViewPercentage', 'avg_view_percentage': 'averageViewPercentage', retention: 'averageViewPercentage',
  'completion rate': 'completion_rate', completion_rate: 'completion_rate', shares: 'shares', saves: 'saved', saved: 'saved', likes: 'likes', comments: 'comments',
  'subscribers gained': 'subscribersGained', 'subscribers': 'subscribersGained', follows: 'follows', 'followers gained': 'follows',
};

export function rowsFromCsv(text: string, source: MetricSource = 'csv-import'): {rows: MetricRow[]; unknownColumns: string[]} {
  const table = parseCsv(text.replace(/^﻿/, ''));
  if (table.length < 2) return {rows: [], unknownColumns: []};
  const header = table[0].map((h) => h.trim().toLowerCase());
  const keys = header.map((h) => ALIASES[h] ?? ALIASES[h.replace(/_/g, ' ')] ?? null);
  const unknownColumns = header.filter((_, i) => !keys[i]);
  const now = new Date().toISOString();
  const rows: MetricRow[] = table.slice(1).map((r) => {
    const row: MetricRow = {id: uid('m'), values: {}, source, importedAt: now};
    r.forEach((cell, i) => {
      const k = keys[i];
      const v = cell.trim();
      if (!k || !v) return;
      if (k === 'url' || k === 'title' || k === 'platform' || k === 'niche') row[k] = v;
      else if (k === 'publishedAt') { const d = new Date(v); if (!Number.isNaN(d.getTime())) row.publishedAt = d.toISOString(); }
      else {
        const num = parseDuration(v);
        if (Number.isFinite(num)) row.values[k] = num;
      }
    });
    return row;
  }).filter((r) => Object.keys(r.values).length > 0);
  return {rows, unknownColumns};
}

function parseDuration(v: string): number {
  const s = v.replace(/[%,\s]/g, '');
  if (/^\d+:\d{2}(:\d{2})?$/.test(s)) return s.split(':').reduce((a, b) => a * 60 + Number(b), 0);
  return Number(s);
}

/** Best posting window from YOUR measured rows; null when the data is too thin. */
export function bestPostingTime(rows: MetricRow[]): {label: string; evidence: string} | null {
  const metric = ['views', 'reach', 'averageViewPercentage'].find((m) => rows.filter((r) => r.publishedAt && r.values[m] !== undefined).length >= 8);
  if (!metric) return null;
  const buckets = new Map<string, number[]>();
  for (const r of rows) {
    if (!r.publishedAt || r.values[metric] === undefined) continue;
    const d = new Date(r.publishedAt);
    const h = d.getHours();
    const part = h < 6 ? 'night (0–6h)' : h < 12 ? 'morning (6–12h)' : h < 17 ? 'afternoon (12–17h)' : 'evening (17–24h)';
    const key = `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]} ${part}`;
    const weekdayKey = `${d.getDay() === 0 || d.getDay() === 6 ? 'Weekend' : 'Weekday'} ${part}`;
    buckets.set(weekdayKey, [...(buckets.get(weekdayKey) ?? []), r.values[metric]]);
    void key;
  }
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const ranked = [...buckets.entries()].filter(([, v]) => v.length >= 2).map(([k, v]) => ({k, m: med(v), n: v.length})).sort((a, b) => b.m - a.m);
  if (ranked.length < 2) return null;
  const total = ranked.reduce((s, r) => s + r.n, 0);
  return {
    label: `${ranked[0].k} (server local time)`,
    evidence: `Measured: median ${metric} ${Math.round(ranked[0].m)} across ${ranked[0].n} posts in that window vs ${Math.round(ranked[1].m)} for the next best (${ranked[1].k}, n=${ranked[1].n}); ${total} posts total. Correlation only — topic and timing are confounded.`,
  };
}
