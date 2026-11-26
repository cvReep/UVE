// The first-cut engine: turns analyzed footage (+ optional recipe and brief)
// into several DISTINCT, fully editable cuts. Every item it creates carries
// provenance and an engineRef so a section can be regenerated later without
// touching anything a person changed.
import {produce} from 'immer';
import {ASPECT_DIMENSIONS, captionStyle, LOOKS, titleStyle} from '../presets';
import type {
  Aspect, Brief, CaptionStyleId, ColorAdjust, Cut, Keyframe, Framing, LookId, MusicMood, ProvenanceSource, RawAnalysis, Recipe,
  SectionRole, TitleStyleId, TransitionKind, MotionKind, VideoItem,
} from '../types';
import {emptyCut, placeholderItem, textItem, trackByName, videoItem, audioItem} from '../factory';
import {mainVideoTrack, quantize, uid, itemEnd, cutDuration, plainClone} from '../timeline';
import {bestTakes, buildUnits, framingFor, similarity, speakerTimeline, splitBySpeaker, stabilizeFaceTracks, tighten, type EngineFootage, type Piece, type Unit} from './units';
import {hookTitleFrom, keywords} from './copy';

export type StrategyId = 'hook-first' | 'story' | 'tight' | 'recipe' | 'highlights' | 'explainer' | 'clips';

export const STRATEGY_INFO: Record<StrategyId, {name: string; description: string}> = {
  'hook-first': {name: 'Cold Open', description: 'Moves your strongest line to the first second, then tells the story. Jump cuts hidden with punch-ins.'},
  story: {name: 'Story Arc', description: 'Best takes in natural order, pauses trimmed but breathing room kept. Calm, credible pacing.'},
  tight: {name: 'Rapid Fire', description: 'Only the highest-scoring lines, aggressive silence removal, a punch-in on every cut.'},
  recipe: {name: 'Recipe Match', description: 'Follows the selected recipe’s structure, timing ranges, captions, sound and colour.'},
  highlights: {name: 'Highlight Reel', description: 'Peak moments by motion and audio energy, cut on the beat of an original music bed.'},
  explainer: {name: 'Explainer', description: 'Question → chapters → recap with chapter titles and clean captions.'},
  clips: {name: 'Repurposed Clips', description: 'Finds the strongest self-contained 20–45 s passages in long footage — one cut each.'},
};

export interface SoundLibrary {
  music: Partial<Record<Exclude<MusicMood, 'none'>, {assetId: string; duration: number; bpm: number}>>;
  sfx: Partial<Record<'whoosh' | 'pop' | 'tick' | 'riser' | 'hit', string>>;
}

export interface GenerateOptions {
  brief: Brief;
  footage: EngineFootage[];
  recipe?: Recipe | null;
  sounds: SoundLibrary;
  strategies?: StrategyId[];
  aspect?: Aspect;
  /** Optional hook titles from the creative model (else heuristic). */
  hookTitles?: string[];
  creativeSource?: ProvenanceSource;
}

interface PlannedSection {
  id: string;
  role: SectionRole;
  label: string;
  units: Unit[];
  transitionIn: TransitionKind;
  motion: MotionKind;
  chapterTitle?: string;
}

interface Plan {
  name: string;
  strategy: StrategyId;
  description: string;
  sections: PlannedSection[];
  captionPreset: CaptionStyleId;
  titlePreset: TitleStyleId;
  maxGap: number;
  removeFillers: boolean;
  punch: boolean;
  shotLen: [number, number] | null;
  music: MusicMood;
  musicDb: number;
  sfx: 'none' | 'sparse' | 'section-changes';
  look: LookId;
  ctaText: string;
  ctaHold: number;
  lowerThird: boolean;
  fit: VideoItem['fit'];
  sourceAudioDb: number;
  hookTitle?: string;
  rationale: string[];
  beatSync?: boolean;
  recipeId?: string;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const sec = (role: SectionRole, label: string, units: Unit[], extra: Partial<PlannedSection> = {}): PlannedSection => ({
  id: uid('sec'), role, label, units, transitionIn: 'cut', motion: 'punch-in', ...extra,
});

export function defaultStrategies(contentType: Brief['contentType'], hasSpeech: boolean, hasRecipe: boolean): StrategyId[] {
  const base: StrategyId[] = !hasSpeech
    ? ['highlights']
    : contentType === 'educational' ? ['explainer', 'hook-first', 'story']
    : contentType === 'gaming' ? ['highlights', 'hook-first']
    : contentType === 'event-recap' ? ['highlights', 'story']
    : contentType === 'repurpose' ? ['clips', 'hook-first']
    : ['hook-first', 'story', 'tight'];
  return hasRecipe ? (['recipe', ...base.filter((s) => s !== 'recipe')] as StrategyId[]).slice(0, 4) : base;
}

function estimate(u: Unit, maxGap: number, removeFillers: boolean): number {
  return sum(tighten(u, maxGap, removeFillers).map((p) => p.srcEnd - p.srcStart));
}

/** Drop the lowest-scoring units (never the protected ones) until the estimate fits the budget. */
function fitBudget(units: Unit[], budget: number, maxGap: number, removeFillers: boolean, protect: Set<string> = new Set()): Unit[] {
  const out = [...units];
  let total = sum(out.map((u) => estimate(u, maxGap, removeFillers)));
  while (total > budget * 1.12 && out.length > 1) {
    const candidates = out.filter((u) => !protect.has(u.key));
    if (!candidates.length) break;
    const worst = candidates.reduce((a, b) => (b.score < a.score ? b : a));
    out.splice(out.indexOf(worst), 1);
    total -= estimate(worst, maxGap, removeFillers);
  }
  return out;
}

// ── Plans per strategy ──────────────────────────────────────────────────────

function basePlan(strategy: StrategyId, brief: Brief, recipe?: Recipe | null): Plan {
  // Caption/title defaults follow YOUR delivery platform, never the reference's aspect.
  void recipe;
  const vertical = brief.platform !== 'youtube';
  return {
    name: STRATEGY_INFO[strategy].name,
    strategy,
    description: STRATEGY_INFO[strategy].description,
    sections: [],
    captionPreset: vertical ? 'bold-pop' : 'minimal',
    titlePreset: 'statement',
    maxGap: 0.3,
    removeFillers: true,
    punch: true,
    shotLen: null,
    music: 'warm-lofi',
    musicDb: -24,
    sfx: 'sparse',
    look: 'clean',
    ctaText: brief.ctaText || 'Follow for more',
    ctaHold: 1.6,
    lowerThird: false,
    fit: 'cover',
    sourceAudioDb: 0,
    rationale: [],
  };
}

function planHookFirst(units: Unit[], brief: Brief, titles: string[] = [], hookIndex = 0): Plan {
  const p = basePlan('hook-first', brief);
  const takes = bestTakes(units).filter((u) => u.hasSpeech);
  if (!takes.length) return p;
  const ranked = [...takes].filter((u) => u.end - u.start <= 6.5).sort((a, b) => b.hookScore - a.hookScore);
  const hook = ranked[Math.min(hookIndex, ranked.length - 1)] ?? takes[0];
  const rest = takes.filter((u) => u.key !== hook.key);
  const hookDur = estimate(hook, 0.22, true);
  const budget = Math.max(6, brief.targetDuration - hookDur);
  const body = fitBudget(rest, budget, p.maxGap, true, new Set(rest.slice(0, 1).map((u) => u.key)));
  const ctxN = Math.min(2, Math.max(1, Math.floor(body.length / 4)));
  p.sections = [
    sec('hook', 'Cold open', [hook], {motion: 'punch-in'}),
    sec('context', 'Context', body.slice(0, ctxN)),
    sec('point', 'Story', body.slice(ctxN, -1)),
    ...(body.length > ctxN ? [sec('payoff', 'Payoff', body.slice(-1), {motion: 'slow-push'})] : []),
  ].filter((s) => s.units.length);
  // Title from a DIFFERENT strong line (premise), so it doesn't duplicate the caption.
  const others = ranked.filter((u) => u.key !== hook.key).map((u) => hookTitleFrom(u.text, {}));
  p.hookTitle = pickTitle([...titles.slice(hookIndex), ...titles, ...others], hook.text, brief);
  p.maxGap = 0.25;
  p.rationale.push(`Opens on “${hook.text.slice(0, 90)}” — strongest hook score (${hook.reasons.slice(0, 3).join(', ') || 'energy and clarity'}), moved from ${fmt(hook.start)} in the source to the first second.`);
  return p;
}

function planStory(units: Unit[], brief: Brief): Plan {
  const p = basePlan('story', brief);
  const takes = bestTakes(units).filter((u) => u.hasSpeech);
  const body = fitBudget(takes, brief.targetDuration, 0.38, true, new Set(takes.slice(0, 1).map((u) => u.key)));
  const n = body.length;
  const a = Math.max(1, Math.round(n * 0.2));
  const b = Math.max(a + 1, Math.round(n * 0.8));
  p.sections = [
    sec('hook', 'Opening', body.slice(0, 1)),
    sec('context', 'Setup', body.slice(1, a + 1)),
    sec('build', 'Development', body.slice(a + 1, b)),
    sec('payoff', 'Resolution', body.slice(b), {motion: 'slow-push', transitionIn: 'cut'}),
  ].filter((s) => s.units.length);
  p.maxGap = 0.38;
  p.punch = false;
  p.captionPreset = brief.platform === 'youtube' ? 'minimal' : 'editorial-reveal';
  p.titlePreset = 'editorial';
  p.lowerThird = !!brief.speakerName;
  p.look = 'warm-film';
  p.sfx = 'none';
  p.hookTitle = brief.title || undefined;
  p.rationale.push('Keeps the source’s narrative order so cause and effect stay intact; pauses capped at 0.38 s to preserve natural rhythm.');
  return p;
}

function planTight(units: Unit[], brief: Brief): Plan {
  const p = basePlan('tight', brief);
  const takes = bestTakes(units).filter((u) => u.hasSpeech);
  const scores = takes.map((u) => u.score).sort((x, y) => x - y);
  const median = scores[scores.length >> 1] ?? 0;
  const strong = takes.filter((u) => u.score >= median);
  const budget = Math.min(brief.targetDuration, 25);
  const body = fitBudget(strong, budget, 0.16, true);
  p.sections = [
    sec('hook', 'Hook', body.slice(0, 1)),
    sec('build', 'Rapid points', body.slice(1)),
  ].filter((s) => s.units.length);
  p.maxGap = 0.16;
  p.captionPreset = brief.platform === 'youtube' ? 'minimal' : 'karaoke-pill';
  p.music = 'driving';
  p.musicDb = -26;
  p.look = 'punchy';
  p.sfx = 'section-changes';
  p.hookTitle = undefined;
  p.rationale.push(`Kept the ${body.length} highest-scoring lines (score ≥ median) and cut every pause longer than 0.16 s.`);
  return p;
}

function planExplainer(units: Unit[], brief: Brief): Plan {
  const p = basePlan('explainer', brief);
  const takes = bestTakes(units).filter((u) => u.hasSpeech);
  const body = fitBudget(takes, Math.max(brief.targetDuration, 30), 0.4, true, new Set(takes.slice(0, 1).map((u) => u.key)));
  const cue = /^(first|second|third|next|finally|then|step \w+|number \w+|the (first|second|third|key|main|last) \w+|also)\b/i;
  const sections: PlannedSection[] = [sec('hook', 'Question', body.slice(0, 1))];
  let current: PlannedSection | null = null;
  let chapter = 0;
  for (const u of body.slice(1)) {
    if (!current || cue.test(u.text.trim()) || (current.units.length >= 3 && sections.length < 5)) {
      chapter++;
      current = sec('point', `Chapter ${chapter}`, [], {transitionIn: chapter > 1 ? 'crossfade' : 'cut', chapterTitle: `${String(chapter).padStart(2, '0')} · ${capWords(keywords(u.text, 2).join(' ')) || 'Next'}`});
      sections.push(current);
    }
    current.units.push(u);
  }
  if (sections.length > 2) {
    const last = sections[sections.length - 1];
    last.role = 'payoff';
    last.label = 'Recap';
    last.chapterTitle = undefined;
    last.motion = 'slow-push';
  }
  p.sections = sections.filter((s) => s.units.length);
  p.maxGap = 0.4;
  p.captionPreset = brief.platform === 'youtube' ? 'minimal' : 'clean-box';
  p.titlePreset = 'editorial';
  p.music = 'calm-pulse';
  p.musicDb = -26;
  p.sfx = 'section-changes';
  p.lowerThird = !!brief.speakerName;
  p.hookTitle = undefined;
  p.rationale.push(`Structured as ${chapter} chapter(s) with on-screen titles, detected from enumeration cues and topic shifts.`);
  return p;
}

function planHighlights(units: Unit[], brief: Brief, sounds: SoundLibrary): Plan {
  const p = basePlan('highlights', brief);
  const mood: Exclude<MusicMood, 'none'> = brief.contentType === 'event-recap' ? 'calm-pulse' : 'driving';
  const bpm = sounds.music[mood]?.bpm ?? 120;
  const beat = 60 / bpm;
  const ranked = [...units].sort((a, b) => b.score - a.score);
  const chosen: Unit[] = [];
  let total = 0;
  for (const u of ranked) {
    if (chosen.some((c) => c.assetId === u.assetId && Math.abs(c.start - u.start) < 2.5)) continue;
    const len = Math.max(beat * 2, Math.floor(Math.min(u.end - u.start, beat * 8) / (beat * 2)) * beat * 2);
    if (total + len > brief.targetDuration * 1.05) continue;
    chosen.push({...u, end: Math.min(u.end, u.start + len), words: u.words.filter((w) => w.start < u.start + len)});
    total += len;
    if (total >= brief.targetDuration) break;
  }
  const top = chosen[0];
  const rest = chosen.slice(1).sort((a, b) => a.order - b.order);
  p.sections = [
    sec('hook', 'Peak moment', top ? [top] : [], {motion: 'dynamic'}),
    sec('build', 'Run-up', rest.slice(0, -1), {motion: 'dynamic'}),
    sec('payoff', 'Finale', rest.slice(-1), {motion: 'slow-push'}),
  ].filter((s) => s.units.length);
  p.maxGap = 99; // keep windows whole: they are cut to the beat
  p.removeFillers = false;
  p.punch = false;
  p.music = mood;
  p.musicDb = -13;
  p.sourceAudioDb = brief.contentType === 'gaming' ? -8 : -14;
  p.captionPreset = 'karaoke-pill';
  p.look = brief.contentType === 'event-recap' ? 'warm-film' : 'punchy';
  p.sfx = 'section-changes';
  p.beatSync = true;
  p.fit = brief.contentType === 'gaming' ? 'contain-blur' : 'cover';
  p.hookTitle = brief.title || undefined;
  p.rationale.push(`Selected ${chosen.length} moments by on-screen motion and audio energy; each lasts a whole number of beats at ${bpm} BPM so cuts land on the music.`);
  return p;
}

function planClips(units: Unit[], brief: Brief): Plan[] {
  const takes = bestTakes(units).filter((u) => u.hasSpeech);
  const windows: {units: Unit[]; score: number; dur: number}[] = [];
  for (let i = 0; i < takes.length; i++) {
    let dur = 0;
    const ws: Unit[] = [];
    for (let j = i; j < takes.length; j++) {
      dur += estimate(takes[j], 0.3, true);
      ws.push(takes[j]);
      if (dur >= 20) {
        if (dur <= 50) windows.push({units: [...ws], dur, score: sum(ws.map((u) => u.score)) / ws.length + ws[0].hookScore * 0.5});
        break;
      }
    }
  }
  windows.sort((a, b) => b.score - a.score);
  const picked: typeof windows = [];
  for (const w of windows) {
    if (picked.some((p) => p.units.some((u) => w.units.includes(u)))) continue;
    picked.push(w);
    if (picked.length >= 3) break;
  }
  return picked.map((w, k) => {
    const p = basePlan('clips', brief);
    p.name = `Clip ${k + 1}`;
    p.sections = [sec('hook', 'Opening line', w.units.slice(0, 1)), sec('point', 'Passage', w.units.slice(1, -1)), sec('payoff', 'Landing', w.units.slice(-1), {motion: 'slow-push'})].filter((s) => s.units.length);
    p.hookTitle = hookTitleFrom(w.units[0].text, {});
    p.rationale.push(`Self-contained passage from ${fmt(w.units[0].start)} (${w.dur.toFixed(0)} s), ranked #${k + 1} of ${windows.length} candidate windows by average line score.`);
    return p;
  });
}

function planRecipe(units: Unit[], brief: Brief, recipe: Recipe, titles: string[] = []): Plan {
  const p = basePlan('recipe', brief, recipe);
  p.name = `Recipe · ${recipe.name.replace(/ recipe$/i, '')}`;
  p.recipeId = recipe.id;
  const speech = units.some((u) => u.hasSpeech);
  const pool = speech ? bestTakes(units).filter((u) => u.hasSpeech) : [...units].sort((a, b) => b.score - a.score);
  const used = new Set<string>();
  const take = (u: Unit) => { used.add(u.key); return u; };
  const available = () => pool.filter((u) => !used.has(u.key));
  const sections: PlannedSection[] = [];
  for (const s of recipe.sections) {
    if (s.role === 'cta' || s.role === 'ending') continue; // rendered as an overlay on the final shot
    const [minD, maxD] = s.durationRange;
    const chosen: Unit[] = [];
    let dur = 0;
    if (s.role === 'hook') {
      const cands = available().filter((u) => estimate(u, recipe.pacing.removeSilencesOver, true) <= maxD * 1.6).sort((a, b) => b.hookScore - a.hookScore);
      const h = cands[0] ?? available()[0];
      if (h) { chosen.push(take(h)); dur += estimate(h, recipe.pacing.removeSilencesOver, true); }
    } else {
      const ordered = s.role === 'payoff' ? available().sort((a, b) => b.energy - a.energy) : available().sort((a, b) => a.order - b.order);
      for (const u of ordered) {
        const d = estimate(u, recipe.pacing.removeSilencesOver, true);
        if (dur >= minD || dur + d > maxD * 1.25) { if (dur >= minD) break; else continue; }
        chosen.push(take(u));
        dur += d;
      }
      if (s.role !== 'payoff') chosen.sort((a, b) => a.order - b.order);
    }
    if (chosen.length) sections.push(sec(s.role, s.label, chosen, {transitionIn: s.transitionIn, motion: s.motion, id: s.id}));
  }
  p.sections = sections;
  p.captionPreset = recipe.captions.enabled ? recipe.captions.style : p.captionPreset;
  if (speech && !recipe.captions.enabled) p.rationale.push('The reference has no speech captions, but your footage is speech-led — captions are on (switch them off in the Captions panel).');
  p.titlePreset = recipe.typography.titleStyle;
  p.maxGap = recipe.pacing.removeSilencesOver;
  p.removeFillers = recipe.pacing.removeFillers;
  p.punch = recipe.pacing.jumpCutPunchIn;
  p.shotLen = [Math.max(0.5, recipe.pacing.targetShotLen * 0.7), Math.max(1, recipe.pacing.targetShotLen * 1.4)];
  p.music = recipe.audio.music ? recipe.audio.musicMood : 'none';
  p.musicDb = speech ? Math.min(recipe.audio.musicLevelDb, -20) : recipe.audio.musicLevelDb;
  if (speech && recipe.audio.musicLevelDb > -20) p.rationale.push(`Music lowered from the recipe’s ${recipe.audio.musicLevelDb} dB to −20 dB and ducked so your voice stays clear.`);
  p.sfx = recipe.audio.sfx;
  p.look = recipe.color.look;
  p.ctaText = recipe.ending.ctaText || brief.ctaText || 'Follow for more';
  p.ctaHold = recipe.ending.type === 'none' || recipe.ending.type === 'loop' ? 0 : recipe.ending.holdSec;
  p.beatSync = !speech;
  const hookText = sections[0]?.units[0]?.text ?? '';
  const alt = pool.filter((u) => u.text && u.text !== hookText).sort((a, b) => b.hookScore - a.hookScore).map((u) => hookTitleFrom(u.text, {}));
  p.hookTitle = recipe.hook.textOnScreen ? pickTitle([...titles, ...alt], hookText, brief) : undefined;
  p.rationale.push(`Follows “${recipe.name}”: ${recipe.sections.length} sections, target shot length ≈ ${recipe.pacing.targetShotLen} s, ${recipe.captions.enabled ? `${recipe.captions.style} captions` : 'no captions'}, ${recipe.audio.music ? `${recipe.audio.musicMood} bed at ${recipe.audio.musicLevelDb} dB` : 'no music'}.`);
  return p;
}

/** A hook title must add information, not repeat the caption under it. */
function pickTitle(candidates: (string | undefined)[], avoid: string, brief: Brief): string | undefined {
  if (brief.title?.trim()) return brief.title.trim();
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!c || seen.has(c)) continue;
    seen.add(c);
    if (similarity(c, avoid) < 0.45) return c;
  }
  return undefined; // better no title than a duplicate of the spoken line
}

const capWords = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

// ── Assembly ────────────────────────────────────────────────────────────────

interface Ctx {
  analyses: Map<string, RawAnalysis | null>;
  speakers: Map<string, {t: number; track: number | null}[]>;
  aspect: Aspect;
  brief: Brief;
  sounds: SoundLibrary;
  source: ProvenanceSource;
}

function colorFix(an: RawAnalysis | null, t: number): ColorAdjust | null {
  const s = an?.shots.find((x) => t >= x.start && t < x.end);
  if (!s) return null;
  const fix: ColorAdjust = {exposure: 0, contrast: 0, saturation: 0, temperature: 0, vignette: 0};
  let changed = false;
  if (s.luma < 0.36) { fix.exposure = Math.min(0.18, (0.45 - s.luma) * 0.6); changed = true; }
  if (s.luma > 0.72) { fix.exposure = -Math.min(0.12, (s.luma - 0.62) * 0.5); changed = true; }
  if (s.saturation < 0.16) { fix.saturation = 0.1; changed = true; }
  if (s.warmth < -0.18) { fix.temperature = 0.1; changed = true; }
  return changed ? fix : null;
}

function splitForRhythm(p: Piece, [minL, maxL]: [number, number]): Piece[] {
  const len = p.srcEnd - p.srcStart;
  if (len <= maxL * 1.15) return [p];
  const target = (minL + maxL) / 2;
  const n = Math.max(2, Math.round(len / target));
  const words = p.unit.words.filter((w) => w.start > p.srcStart && w.end < p.srcEnd);
  const cuts: number[] = [];
  for (let k = 1; k < n; k++) {
    const ideal = p.srcStart + (len / n) * k;
    let best = ideal;
    let bd = Infinity;
    for (let i = 1; i < words.length; i++) {
      const g = (words[i - 1].end + words[i].start) / 2;
      const d = Math.abs(g - ideal);
      if (d < bd) { bd = d; best = g; }
    }
    if (words.length < 2) best = ideal;
    if (best - (cuts[cuts.length - 1] ?? p.srcStart) >= minL * 0.7 && p.srcEnd - best >= minL * 0.7) cuts.push(best);
  }
  const bounds = [p.srcStart, ...cuts, p.srcEnd];
  return bounds.slice(0, -1).map((s, i) => ({...p, srcStart: s, srcEnd: bounds[i + 1]}));
}

function assemble(plan: Plan, ctx: Ctx): Cut {
  const {aspect, brief, sounds} = ctx;
  const dims = ASPECT_DIMENSIONS[aspect];
  const canvasAspect = dims.width / dims.height;
  const accent = brief.brandColor || '#FFD43B';
  const fps = 30;
  const cut = emptyCut(plan.name, aspect, {fps, strategy: plan.strategy, accent, provenance: {source: ctx.source, detail: `${STRATEGY_INFO[plan.strategy].name} strategy`}});
  cut.description = plan.description;
  cut.look = plan.look;
  cut.recipeId = plan.recipeId;
  cut.captions.style = captionStyle(plan.captionPreset, accent, aspect);
  const prov = (detail: string) => ({source: ctx.source, detail});
  const v1 = mainVideoTrack(cut)!;
  const t1 = trackByName(cut, 'T1')!;
  const t2 = trackByName(cut, 'T2')!;
  const v2 = trackByName(cut, 'V2')!;
  const a1 = trackByName(cut, 'A1')!;
  const a2 = trackByName(cut, 'A2')!;

  let cursor = 0;
  let last: Piece | null = null;
  let punchOn = false;
  let removedSilence = 0;
  let speakerSwitches = 0;
  const sectionSpans: {s: PlannedSection; start: number; end: number}[] = [];
  const takeNotes: string[] = [];

  for (const s of plan.sections) {
    const secStart = cursor;
    let first = true;
    for (const u of s.units) {
      const an = ctx.analyses.get(u.assetId) ?? null;
      const srcAspect = an && an.height ? an.width / an.height : canvasAspect;
      let pieces = tighten(u, plan.maxGap, plan.removeFillers);
      removedSilence += Math.max(0, u.end - u.start - sum(pieces.map((p) => p.srcEnd - p.srcStart)));
      const tl = ctx.speakers.get(u.assetId);
      if (tl?.length && Math.abs(srcAspect / canvasAspect - 1) > 0.2 && plan.fit === 'cover') pieces = pieces.flatMap((p) => splitBySpeaker(p, tl));
      if (plan.shotLen) pieces = pieces.flatMap((p) => splitForRhythm(p, plan.shotLen!));
      if (u.takes > 1) takeNotes.push(`Best of ${u.takes} takes for “${u.text.slice(0, 48)}${u.text.length > 48 ? "…" : ""}” (confidence, fluency, energy).`);
      for (const p of pieces) {
        const dur = quantize(p.srcEnd - p.srcStart, fps);
        if (dur < 2 / fps) continue;
        const jump = !!last && last.assetId === p.assetId && Math.abs(p.srcStart - last.srcEnd) > 0.04;
        const speakerChanged = !!last && last.speaker !== p.speaker;
        if (speakerChanged) { speakerSwitches++; punchOn = false; }
        else if (plan.punch && jump) punchOn = !punchOn;
        const zoom = s.motion === 'punch-in' && punchOn ? 1.14 : s.role === 'hook' && first && plan.punch ? 1.06 : 1;
        let framing: Keyframe<Framing>[] = plan.fit === 'cover' ? framingFor(an, p.srcStart, p.srcEnd, canvasAspect, p.speaker, zoom, dur) : [{t: 0, value: {x: 0.5, y: 0.5, zoom: 1}, ease: 'ease'}];
        if ((s.motion === 'slow-push' || s.motion === 'dynamic') && dur > 1.6) {
          const v = framing[framing.length - 1].value;
          framing = [...framing.filter((k) => k.t < dur - 0.1), {t: dur, value: {...v, zoom: v.zoom * (s.motion === 'dynamic' ? 1.08 : 1.05)}, ease: 'linear'}];
          framing[0] = {...framing[0], ease: 'linear'};
        }
        const fix = colorFix(an, p.srcStart);
        const item = videoItem({
          assetId: p.assetId, start: quantize(cursor, fps), duration: dur, in: p.srcStart, framing, fit: plan.fit,
          volumeDb: plan.sourceAudioDb, enhanceVoice: u.hasSpeech,
          color: fix ?? {exposure: 0, contrast: 0, saturation: 0, temperature: 0, vignette: 0},
          provenance: prov(`${s.label}${u.reasons.length && s.role === 'hook' ? ` · ${u.reasons.slice(0, 2).join(', ')}` : ''}${fix ? ' · exposure/colour correction suggested from analysis' : ''}`),
          sectionId: s.id,
          engineRef: {group: u.group, take: u.take, unit: u.key, role: s.role},
          transitionIn: first && cursor > 0 && s.transitionIn !== 'cut' ? {kind: s.transitionIn, duration: s.transitionIn === 'crossfade' ? 0.3 : 0.4} : undefined,
          label: u.text ? u.text.slice(0, 40) : undefined,
        });
        v1.items.push(item);
        cursor = quantize(cursor + dur, fps);
        last = p;
        first = false;
      }
    }
    if (cursor > secStart) sectionSpans.push({s, start: secStart, end: cursor});
  }

  const total = cursor;
  // ── Text overlays ──
  const vertical = aspect !== '16:9';
  if (plan.hookTitle && total > 1) {
    const hookEnd = sectionSpans[0]?.end ?? 2.5;
    t1.items.push(textItem('title', plan.hookTitle, {
      start: 0, duration: quantize(Math.min(Math.max(1.6, hookEnd), 2.8), fps), position: {x: 0.5, y: vertical ? 0.2 : 0.18},
      style: titleStyle(plan.titlePreset, accent, aspect), provenance: prov('Hook title condensed from your strongest line'), sectionId: sectionSpans[0]?.s.id,
      engineRef: {group: 'hook-title', take: 0, unit: 'hook-title', role: 'hook'},
    }, aspect, accent));
  }
  if (plan.lowerThird && brief.speakerName) {
    const at = Math.min(total - 1, (sectionSpans[0]?.end ?? 0) + 0.4);
    if (at > 0) t2.items.push(textItem('lower-third', brief.speakerName, {
      start: quantize(at, fps), duration: 3, subtext: brief.speakerTitle || undefined,
      position: vertical ? {x: 0.08, y: 0.17} : {x: 0.06, y: 0.8}, provenance: prov('Lower third from your brief'),
    }, aspect, accent));
  }
  for (const span of sectionSpans) {
    if (!span.s.chapterTitle) continue;
    t2.items.push(textItem('chapter', span.s.chapterTitle, {
      start: quantize(span.start + 0.1, fps), duration: Math.min(2.4, span.end - span.start - 0.1), provenance: prov('Chapter title from topic detection'),
      position: vertical ? {x: 0.08, y: 0.16} : {x: 0.06, y: 0.14}, sectionId: span.s.id,
    }, aspect, accent));
  }
  if (plan.ctaHold > 0 && total > plan.ctaHold + 1) {
    t1.items.push(textItem('cta', plan.ctaText, {
      start: quantize(total - plan.ctaHold, fps), duration: quantize(plan.ctaHold, fps), position: {x: 0.5, y: vertical ? 0.2 : 0.2},
      style: titleStyle('boxed', accent, aspect), provenance: prov('Call to action from your brief'), engineRef: {group: 'cta', take: 0, unit: 'cta', role: 'cta'},
    }, aspect, accent));
  }

  // ── B-roll suggestions (placeholders, never rendered unless you opt in) ──
  let lastPh = -99;
  for (const it of v1.items) {
    if (it.type !== 'video' || !it.engineRef || ['hook', 'cta'].includes(it.engineRef.role ?? '')) continue;
    if (it.duration < 2.4 || it.start - lastPh < 7) continue;
    const text = it.label ?? '';
    const kw = keywords(text, 2);
    if (!kw.length) continue;
    v2.items.push(placeholderItem({
      start: quantize(it.start + 0.4, fps), duration: quantize(Math.min(2.2, it.duration - 0.6), fps),
      description: `B-roll idea: “${kw.join(' / ')}” — a cutaway that shows what is being said (close-up, screen recording or detail shot). Drop your own clip here.`,
      provenance: {source: 'placeholder', detail: `Suggested by the ${ctx.source === 'model' ? 'creative model' : 'heuristic engine'} from the transcript`},
    }));
    lastPh = it.start;
  }

  // ── Music bed (original, generated) ──
  if (plan.music !== 'none') {
    const bed = sounds.music[plan.music as Exclude<MusicMood, 'none'>];
    if (bed) {
      let t = 0;
      while (t < total - 0.05) {
        const d = Math.min(bed.duration - 0.05, total - t);
        a1.items.push(audioItem({
          assetId: bed.assetId, start: quantize(t, fps), duration: quantize(d, fps), role: 'music', volumeDb: plan.musicDb,
          duck: plan.sections.some((s) => s.units.some((u) => u.hasSpeech)), duckDb: -9, fadeIn: t === 0 ? 0.6 : 0, fadeOut: t + d >= total - 0.05 ? 1.4 : 0,
          provenance: {source: 'generated-asset', detail: `Original ${plan.music} bed generated by this app (royalty-free)`},
        }));
        t += d;
      }
      const beat = 60 / bed.bpm;
      for (let bt = 0; bt < total && cut.markers.length < 600; bt += beat) cut.markers.push({id: uid('mk'), t: +bt.toFixed(3), label: '', kind: 'beat'});
    }
  }
  // ── Sound design ──
  if (plan.sfx !== 'none') {
    const placed: number[] = [];
    const place = (kind: keyof SoundLibrary['sfx'], t: number, db: number, detail: string) => {
      const id = sounds.sfx[kind];
      if (!id || t < 0 || placed.some((p) => Math.abs(p - t) < 3)) return;
      placed.push(t);
      a2.items.push(audioItem({assetId: id, start: quantize(t, fps), duration: kind === 'whoosh' ? 0.55 : kind === 'hit' ? 0.9 : 0.2, role: 'sfx', volumeDb: db, duck: false, fadeIn: 0, fadeOut: 0, provenance: {source: 'generated-asset', detail}}));
    };
    if (plan.hookTitle) place('pop', 0.02, -22, 'Soft pop under the hook title');
    for (const span of sectionSpans.slice(1)) {
      if (plan.sfx === 'section-changes' || span.s.transitionIn !== 'cut') place('whoosh', span.start - 0.28, -21, `Whoosh into “${span.s.label}”`);
    }
    if (plan.ctaHold > 0 && total > plan.ctaHold + 1) place('tick', total - plan.ctaHold, -20, 'Tick as the call to action lands');
  }
  for (const span of sectionSpans) cut.markers.push({id: uid('mk'), t: span.start, label: span.s.label, kind: 'section'});
  cut.markers.sort((a, b) => a.t - b.t);

  // ── Rationale ──
  const srcTotal = sum(plan.sections.flatMap((s) => s.units.map((u) => u.end - u.start)));
  cut.rationale = [
    ...plan.rationale,
    `${sectionSpans.length} sections, ${v1.items.length} shots, ${total.toFixed(1)} s total (from ${srcTotal.toFixed(1)} s of selected source).`,
    removedSilence > 0.5 ? `Removed ${removedSilence.toFixed(1)} s of dead air${plan.removeFillers ? ' and filler words' : ''}.` : '',
    speakerSwitches > 0 ? `Reframed for ${aspect} on the active speaker — ${speakerSwitches} speaker switch(es) cut like a two-camera edit.` : '',
    ...takeNotes.slice(0, 4),
    `Look: ${LOOKS[plan.look].label}. Captions: ${plan.captionPreset}.`,
  ].filter(Boolean);
  return cut;
}


function makeCtx(opts: GenerateOptions): Ctx {
  const analyses = new Map(opts.footage.map((f) => [f.asset.id, f.analysis ? stabilizeFaceTracks(f.analysis) : null] as const));
  const speakers = new Map([...analyses.entries()].map(([id, an]) => [id, speakerTimeline(an?.faces ?? [])] as const));
  // Target aspect comes from YOUR platform, never from the reference's aspect.
  const aspect: Aspect = opts.aspect ?? (opts.brief.platform === 'youtube' ? '16:9' : '9:16');
  return {analyses, speakers, aspect, brief: opts.brief, sounds: opts.sounds, source: opts.creativeSource ?? 'heuristic'};
}

/** Generate several distinct cuts. */
export function generateCuts(opts: GenerateOptions): Cut[] {
  const units = buildUnits(opts.footage);
  const ctx = makeCtx(opts);
  const hasSpeech = units.some((u) => u.hasSpeech);
  const strategies = (opts.strategies?.length ? opts.strategies : defaultStrategies(opts.brief.contentType, hasSpeech, !!opts.recipe))
    .filter((s) => s !== 'recipe' || !!opts.recipe)
    .map((s) => (!hasSpeech && s !== 'highlights' && s !== 'recipe' ? 'highlights' : s));
  const plans: Plan[] = [];
  for (const s of [...new Set(strategies)]) {
    if (s === 'hook-first') plans.push(planHookFirst(units, opts.brief, opts.hookTitles ?? []));
    else if (s === 'story') plans.push(planStory(units, opts.brief));
    else if (s === 'tight') plans.push(planTight(units, opts.brief));
    else if (s === 'explainer') plans.push(planExplainer(units, opts.brief));
    else if (s === 'highlights') plans.push(planHighlights(units, opts.brief, opts.sounds));
    else if (s === 'clips') plans.push(...planClips(units, opts.brief));
    else if (s === 'recipe' && opts.recipe) plans.push(planRecipe(units, opts.brief, opts.recipe, opts.hookTitles ?? []));
  }
  return plans.filter((p) => p.sections.length).map((p) => assemble(p, ctx));
}

/** N cuts sharing a body but opening on different hooks — for A/B testing. */
export function hookVariants(opts: GenerateOptions, n = 3): Cut[] {
  const units = buildUnits(opts.footage);
  const ctx = makeCtx(opts);
  const group = uid('var');
  const out: Cut[] = [];
  const titles = opts.hookTitles ?? [];
  for (let i = 0; i < n; i++) {
    const plan = planHookFirst(units, opts.brief, titles, i);
    if (!plan.sections.length) break;
    plan.name = `Hook ${String.fromCharCode(65 + i)}`;
    const c = assemble(plan, ctx);
    c.variantOf = group;
    if (out.some((o) => o.rationale[0] === c.rationale[0])) break; // ran out of distinct hooks
    out.push(c);
  }
  return out;
}

// ── Section regeneration ────────────────────────────────────────────────────

export interface RegenerateResult {cut: Cut; changed: number; kept: number; notes: string[]}

/**
 * Regenerate only [start, end): AI-made shots there are swapped for alternate
 * takes (or re-tightened with a different rhythm) and AI titles get a new
 * variant. Anything a person edited — or locked — stays exactly as it is.
 */
export function regenerateRange(cut: Cut, range: [number, number], opts: GenerateOptions, seed = 1): RegenerateResult {
  const units = buildUnits(opts.footage);
  const ctx = makeCtx({...opts, aspect: cut.settings.aspect});
  const byKey = new Map(units.map((u) => [u.key, u]));
  const byGroup = new Map<string, Unit[]>();
  for (const u of units) byGroup.set(u.group, [...(byGroup.get(u.group) ?? []), u].sort((a, b) => a.take - b.take));
  const notes: string[] = [];
  let changed = 0;
  let kept = 0;
  const [a, b] = range;
  const fps = cut.settings.fps;
  const dims = {w: cut.settings.width, h: cut.settings.height};

  const next = produce(cut, (d) => {
    const v1 = d.tracks.find((t) => t.id === d.captions.sourceTrackId) ?? d.tracks.find((t) => t.kind === 'video')!;
    if (v1.locked) { notes.push('Main track is locked.'); return; }
    const inRange = v1.items.filter((it) => it.start < b && itemEnd(it) > a);
    // contiguous runs of regenerable items
    const runs: VideoItem[][] = [];
    let curRun: VideoItem[] = [];
    for (const it of [...v1.items].sort((x, y) => x.start - y.start)) {
      const regenerable = inRange.includes(it) && it.type === 'video' && !!it.engineRef && !it.provenance.humanEdited && (it.provenance.source === 'heuristic' || it.provenance.source === 'model');
      if (regenerable) curRun.push(it as VideoItem);
      else {
        if (inRange.includes(it)) kept++;
        if (curRun.length) runs.push(curRun);
        curRun = [];
      }
    }
    if (curRun.length) runs.push(curRun);
    // process right-to-left so ripple shifts don't disturb earlier runs
    for (const run of runs.reverse()) {
      const runStart = run[0].start;
      const runEnd = itemEnd(run[run.length - 1]);
      const unitKeys = [...new Set(run.map((r) => r.engineRef!.unit))];
      const newItems: VideoItem[] = [];
      let cursor = runStart;
      for (const key of unitKeys) {
        const orig = byKey.get(key);
        const sample = run.find((r) => r.engineRef!.unit === key)!;
        if (!orig) { for (const r of run.filter((x) => x.engineRef!.unit === key)) { newItems.push({...plainClone(r), start: cursor} as VideoItem); cursor += r.duration; } continue; }
        const takes = byGroup.get(orig.group) ?? [orig];
        const alt = takes.length > 1 ? takes[(takes.findIndex((t) => t.key === orig.key) + seed) % takes.length] : orig;
        const gap = takes.length > 1 ? 0.3 : (seed % 2 ? 0.18 : 0.4);
        const an = ctx.analyses.get(alt.assetId) ?? null;
        let pieces = tighten(alt, gap, true);
        const tl = ctx.speakers.get(alt.assetId);
        const srcAspect = an && an.height ? an.width / an.height : dims.w / dims.h;
        if (tl?.length && Math.abs(srcAspect / (dims.w / dims.h) - 1) > 0.2 && sample.fit === 'cover') pieces = pieces.flatMap((p) => splitBySpeaker(p, tl));
        let punch = seed % 2 === 0;
        for (const p of pieces) {
          const dur = quantize(p.srcEnd - p.srcStart, fps);
          if (dur < 2 / fps) continue;
          punch = !punch;
          const zoom = punch ? 1.12 : 1;
          newItems.push({
            ...plainClone(sample), id: uid('vid'), assetId: alt.assetId, in: p.srcStart, start: quantize(cursor, fps), duration: dur,
            framing: framingFor(an, p.srcStart, p.srcEnd, dims.w / dims.h, p.speaker, zoom, dur),
            engineRef: {...sample.engineRef!, unit: alt.key, take: alt.take},
            provenance: {source: ctx.source, detail: `Regenerated · ${takes.length > 1 ? `take ${alt.take + 1} of ${takes.length}` : 'new rhythm'}`},
            transitionIn: cursor === runStart ? sample.transitionIn : undefined,
          } as VideoItem);
          cursor = quantize(cursor + dur, fps);
        }
        notes.push(takes.length > 1 ? `Swapped “${orig.text.slice(0, 40)}…” to take ${alt.take + 1} of ${takes.length}.` : `Re-cut “${orig.text.slice(0, 40)}…” with a ${gap < 0.3 ? 'tighter' : 'looser'} rhythm.`);
      }
      const delta = cursor - runEnd;
      v1.items = v1.items.filter((it) => !run.some((r) => r.id === it.id));
      // ripple everything after the run on every unlocked track
      for (const tr of d.tracks) {
        if (tr.locked) continue;
        for (const it of tr.items) if (it.start >= runEnd - 1e-6) it.start = quantize(Math.max(0, it.start + delta), fps);
      }
      v1.items.push(...(newItems as typeof v1.items));
      v1.items.sort((x, y) => x.start - y.start);
      changed += run.length;
    }
    // AI titles inside the range get a new variant
    const titles = opts.hookTitles?.length ? opts.hookTitles : bestTakes(units).filter((u) => u.hasSpeech).sort((x, y) => y.hookScore - x.hookScore).slice(0, 4).map((u) => hookTitleFrom(u.text, {}));
    for (const tr of d.tracks) {
      if (tr.kind !== 'text' || tr.locked) continue;
      for (const it of tr.items) {
        if (it.type !== 'text' || it.template !== 'title' || it.provenance.humanEdited || it.start >= b || itemEnd(it) <= a) continue;
        const idx = titles.indexOf(it.text);
        const nt = titles[(idx + 1 + titles.length) % Math.max(1, titles.length)];
        if (nt && nt !== it.text) { it.text = nt; it.provenance = {source: ctx.source, detail: 'Regenerated hook title variant'}; changed++; notes.push(`New title: “${nt}”.`); }
      }
    }
    // fix the music bed length after ripple
    const total = cutDuration(d as Cut);
    for (const tr of d.tracks) for (const it of tr.items) if (it.type === 'audio' && it.role === 'music' && itemEnd(it) > total) it.duration = Math.max(0.1, total - it.start);
    d.updatedAt = new Date().toISOString();
  });
  if (kept) notes.push(`Kept ${kept} item(s) you edited or that weren’t AI-generated.`);
  return {cut: next, changed, kept, notes};
}

/** Switch a cut's aspect ratio: recompute reframing, rescale type. */
export function reframeCut(cut: Cut, aspect: Aspect, footage: EngineFootage[]): Cut {
  const ctx = makeCtx({brief: {} as Brief, footage, sounds: {music: {}, sfx: {}}, aspect});
  const dims = ASPECT_DIMENSIONS[aspect];
  const oldScale = cut.settings.width / Math.min(cut.settings.width, cut.settings.height);
  const newScale = dims.width / Math.min(dims.width, dims.height);
  const k = oldScale / newScale;
  return produce(cut, (d) => {
    d.settings = {...d.settings, ...dims, aspect};
    d.captions.style = {...captionStyle(d.captions.style.preset, d.captions.style.activeColor, aspect), color: d.captions.style.color, activeColor: d.captions.style.activeColor, background: d.captions.style.background};
    for (const tr of d.tracks) for (const it of tr.items) {
      if (it.type === 'video') {
        const an = ctx.analyses.get(it.assetId) ?? null;
        const zoom = it.framing[0]?.value.zoom ?? 1;
        const tl = ctx.speakers.get(it.assetId) ?? [];
        const sp = tl.filter((s) => s.t >= it.in && s.t < it.in + it.duration * it.speed).map((s) => s.track);
        const speaker = sp.length ? sp.sort((x, y) => sp.filter((v) => v === y).length - sp.filter((v) => v === x).length)[0] : null;
        it.framing = framingFor(an, it.in, it.in + it.duration * it.speed, dims.width / dims.height, speaker, zoom, it.duration, it.speed) as typeof it.framing;
      }
      if (it.type === 'text') it.style.fontSize = +(it.style.fontSize * k).toFixed(4);
    }
    d.updatedAt = new Date().toISOString();
  });
}
