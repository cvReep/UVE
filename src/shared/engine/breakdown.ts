// Turns MEASURED worker output into a creative breakdown.
// Every insight is either an `observation` (what the file contains, with the
// measurement as evidence) or an `inference` (an editor's hypothesis about why
// it may work, with a confidence level). The UI never blurs the two.
import type {
  Breakdown, Insight, InsightCategory, OcrItem, RawAnalysis, ReferenceFeatures, ShotAnalysis, StoryBeat, TranscriptWord,
} from '../types';

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (n: number) => `${Math.round(n * 100)}%`;
export const tc = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
};

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const CTA_WORDS = /\b(follow|subscribe|comment|like|share|link in bio|link below|save this|coming soon|sign up|download|join|watch (the )?full|part (two|2)|tap|click)\b/i;
const QUESTION_START = /^(why|how|what|who|when|where|did|do|does|is|are|can|could|would|should|have)\b/i;
const IMPERATIVE_START = /^(look|stop|watch|wait|listen|imagine|try|don't|never|always|here's|this is|meet|get|make|let me)\b/i;

export function classifySpokenHook(text: string): {type: string; label: string} {
  const t = text.trim();
  if (!t) return {type: 'none', label: 'No speech'};
  if (/\?$/.test(t) || QUESTION_START.test(t)) return {type: 'question', label: 'Question'};
  if (/\b\d+\b/.test(t)) return {type: 'number', label: 'Specific number / list'};
  if (IMPERATIVE_START.test(t)) return {type: 'imperative', label: 'Direct command'};
  if (/!$/.test(t)) return {type: 'exclamation', label: 'Exclamation'};
  if (/^(so|yesterday|last|when i|i was|i just|today)\b/i.test(t)) return {type: 'story', label: 'Story opener'};
  if (/\b(never|always|worst|best|secret|truth|mistake|nobody|everyone)\b/i.test(t)) return {type: 'bold-claim', label: 'Bold claim'};
  return {type: 'statement', label: 'Statement'};
}

function textInWindow(words: TranscriptWord[], a: number, b: number) {
  return words.filter((w) => w.start >= a && w.start < b).map((w) => w.w).join(' ');
}

/** Merge OCR fragments of one shot into readable lines. */
function shotText(s: ShotAnalysis): {lines: string[]; items: OcrItem[]} {
  const items = [...(s.text ?? [])].sort((a, b) => b.text.length - a.text.length);
  const lines: string[] = [];
  for (const it of items) {
    const norm = it.text.replace(/\s+/g, '').toLowerCase();
    if (lines.some((l) => l.replace(/\s+/g, '').toLowerCase().includes(norm))) continue;
    lines.push(it.text);
  }
  return {lines, items};
}

const vertZone = (y: number) => (y < 0.33 ? 'top' : y > 0.66 ? 'bottom' : 'middle');

export function buildBreakdown(a: RawAnalysis, name = 'reference'): Breakdown {
  const insights: Insight[] = [];
  let n = 0;
  const add = (category: InsightCategory, kind: Insight['kind'], text: string, extra: Partial<Insight> = {}) => {
    const ins: Insight = {id: `ins${++n}`, category, kind, text, source: kind === 'observation' ? 'measured' : 'heuristic', ...extra};
    insights.push(ins);
    return ins.id;
  };
  const dur = a.duration || 0.001;
  const shots = a.shots.length ? a.shots : [{index: 0, start: 0, end: dur, thumbUrl: '', luma: 0.5, saturation: 0.3, contrast: 0.2, warmth: 0, palette: [], motion: 0, cameraMotion: 'static', faceCount: 0, faceArea: 0, framing: 'none', text: [], transitionIn: 'start'} as ShotAnalysis];
  const lens = shots.map((s) => s.end - s.start);
  const words = a.transcript?.words ?? [];
  const audio = a.audio;
  const cutsTimes = shots.slice(1).map((s) => s.start);
  const cutsPerMinute = (cutsTimes.length / dur) * 60;
  const avgShot = mean(lens);
  const medShot = median(lens);
  const music = audio ? mean(audio.musicLikelihood) : 0;
  const rhythm = (audio as unknown as {rhythmStrength?: number})?.rhythmStrength ?? 0;
  const musicPresent = !!audio && music > 0.42 && rhythm > 0.25;
  const speechSec = words.reduce((s, w) => s + (w.end - w.start), 0);
  const speechLed = words.length > 8 && speechSec / dur > 0.25;
  const wpm = words.length > 8 ? (words.length / Math.max(1, speechSec * 1.25)) * 60 : null;

  // cuts on beat
  let cutsOnBeatPct: number | null = null;
  if (musicPresent && audio?.beats.length && cutsTimes.length >= 3) {
    const hits = cutsTimes.filter((c) => audio.beats.some((b) => Math.abs(b - c) <= 0.1)).length;
    cutsOnBeatPct = hits / cutsTimes.length;
  }

  // text & faces coverage (time-weighted)
  const textShots = shots.filter((s) => shotText(s).lines.length > 0);
  const textCoverage = textShots.reduce((t, s) => t + (s.end - s.start), 0) / dur;
  const faceCoverage = shots.filter((s) => s.faceCount > 0).reduce((t, s) => t + (s.end - s.start), 0) / dur;

  // ── Cuts & pacing ──
  add('cuts', 'observation', `${shots.length} shots in ${r1(dur)} s — average ${r2(avgShot)} s, median ${r2(medShot)} s (${r1(cutsPerMinute)} cuts per minute).`, {evidence: `Shot boundaries detected by histogram distance + frame-difference spikes (${a.engines.shots ?? 'OpenCV'}).`});
  const pacing: {t: number; cuts: number}[] = [];
  for (let t = 0; t < dur; t += 5) pacing.push({t, cuts: cutsTimes.filter((c) => c >= t && c < t + 5).length});
  if (pacing.length >= 3) {
    const half = Math.floor(pacing.length / 2);
    const first = mean(pacing.slice(0, half).map((p) => p.cuts));
    const second = mean(pacing.slice(half).map((p) => p.cuts));
    if (second > first * 1.4 && second - first >= 0.5) {
      add('pacing', 'observation', `Cutting accelerates: ${r1(first)} cuts per 5 s in the first half vs ${r1(second)} in the second.`, {time: [dur / 2, dur]});
      add('pacing', 'inference', 'Accelerating cuts build momentum toward the payoff — the edit "speeds up" as stakes rise, a classic trailer and recap shape.', {confidence: 'medium'});
    } else if (first > second * 1.4 && first - second >= 0.5) {
      add('pacing', 'observation', `Front-loaded pacing: ${r1(first)} cuts per 5 s early vs ${r1(second)} later.`, {time: [0, dur / 2]});
      add('pacing', 'inference', 'Dense early cutting earns attention fast, then the edit relaxes so the message can land.', {confidence: 'medium'});
    }
  }
  if (avgShot < 1.6) add('pacing', 'inference', `Short average shots (${r2(avgShot)} s) keep the eye moving; each new image re-asks for attention. Works best when every shot carries information.`, {confidence: 'medium'});
  else if (avgShot > 6) add('pacing', 'inference', `Long takes (${r1(avgShot)} s average) let performance or argument carry the video — retention depends on what is said, not on cutting.`, {confidence: 'medium'});

  // ── Hook (first ~3 s) ──
  const hookEnd = Math.min(dur, Math.max(2.5, Math.min(3.5, shots.find((s) => s.end >= 2.5)?.end ?? 3)));
  const firstCut = cutsTimes[0] ?? null;
  const hookIds: string[] = [];
  hookIds.push(firstCut !== null && firstCut <= 3
    ? add('hook-visual', 'observation', `First cut at ${r2(firstCut)} s.`, {time: [0, firstCut]})
    : add('hook-visual', 'observation', 'No cut in the first 3 s — the opening image holds.', {time: [0, Math.min(3, dur)]}));
  const firstShot = shots[0];
  const firstLines = shotText(firstShot);
  if (firstLines.lines.length) {
    const it = firstLines.items[0];
    const upper = firstLines.lines.join(' ').replace(/[^A-Za-z]/g, '').length > 0 && firstLines.lines.join(' ') === firstLines.lines.join(' ').toUpperCase();
    hookIds.push(add('hook-visual', 'observation', `On-screen text in the opening shot: “${firstLines.lines.slice(0, 2).join(' / ')}” (${vertZone(it.box.y + it.box.h / 2)} of frame${upper ? ', all caps' : ''}).`, {time: [firstShot.start, firstShot.end], evidence: `OCR (${a.engines.ocr ?? 'RapidOCR'}), confidence ${pct(it.conf)}.`}));
    hookIds.push(add('hook-visual', 'inference', 'Text in the first second lets sound-off viewers grasp the premise before deciding to scroll.', {confidence: 'medium'}));
  }
  if (firstShot.faceCount > 0) {
    hookIds.push(add('hook-visual', 'observation', `Opens on ${firstShot.faceCount === 1 ? 'a face' : `${firstShot.faceCount} faces`} (${firstShot.framing}).`, {time: [0, Math.min(firstShot.end, 3)]}));
    hookIds.push(add('hook-visual', 'inference', 'Faces are detected and prioritised within milliseconds; a person on screen immediately suggests "someone is about to tell me something".', {confidence: 'medium'}));
  }
  const hookSpeech = textInWindow(words, 0, hookEnd + 0.5);
  const hookType = classifySpokenHook(hookSpeech.split(/(?<=[.?!])\s/)[0] ?? '');
  if (hookSpeech) {
    hookIds.push(add('hook-spoken', 'observation', `First words: “${hookSpeech.slice(0, 120)}” — pattern: ${hookType.label.toLowerCase()}.`, {time: [0, hookEnd], evidence: `Transcript (${a.transcript?.engine}).`}));
    const why: Record<string, string> = {
      question: 'An opening question opens a loop the viewer wants closed — they stay for the answer.',
      imperative: 'A direct command ("look", "stop", "watch") creates urgency and addresses the viewer personally.',
      exclamation: 'Starting at peak emotion drops the viewer into the middle of something, skipping the warm-up.',
      number: 'A specific number promises structure and a defined payoff.',
      'bold-claim': 'A strong claim creates tension the rest of the video must resolve.',
      story: 'A story opener promises a narrative arc — retention depends on fast escalation.',
      statement: 'A plain statement relies on the visuals or delivery to hook; consider testing a question or bolder variant.',
    };
    if (why[hookType.type]) hookIds.push(add('hook-spoken', 'inference', why[hookType.type], {confidence: hookType.type === 'statement' ? 'low' : 'medium'}));
  } else if (!speechLed) {
    hookIds.push(add('hook-spoken', 'observation', 'No speech in the opening — the hook is visual and musical.', {time: [0, hookEnd]}));
  }
  if (audio && audio.rmsDb.length > 20) {
    const first = mean(audio.rmsDb.slice(0, 10));
    const med = median(audio.rmsDb);
    if (first > med + 3) {
      hookIds.push(add('audio', 'observation', `Opens loud: first second averages ${r1(first - med)} dB above the video's median level.`, {time: [0, 1]}));
      hookIds.push(add('audio', 'inference', 'Starting at full energy (rather than fading in) matches the abruptness of the scroll.', {confidence: 'low'}));
    }
  }

  // ── Captions & typography ──
  const allText = shots.flatMap((s) => (s.text ?? []).map((t) => ({...t, shot: s})));
  if (allText.length) {
    const spokenSet = new Set(words.map((w) => w.w.toLowerCase().replace(/[^a-z0-9]/g, '')));
    let captionLike = 0;
    for (const t of allText) {
      const toks = t.text.toLowerCase().split(/\s+/).map((x) => x.replace(/[^a-z0-9]/g, '')).filter(Boolean);
      if (toks.length && toks.filter((x) => spokenSet.has(x)).length / toks.length > 0.6) captionLike++;
    }
    const zones = allText.map((t) => vertZone(t.box.y + t.box.h / 2));
    const zoneCount = (z: string) => zones.filter((x) => x === z).length;
    const mainZone = ['top', 'middle', 'bottom'].sort((x, y) => zoneCount(y) - zoneCount(x))[0];
    const letters = allText.map((t) => t.text.replace(/[^A-Za-z]/g, '')).join('');
    const upperRatio = letters.length ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0;
    const sizes = allText.map((t) => t.box.h);
    const colors = allText.map((t) => t.color).filter(Boolean) as string[];
    const bgs = allText.map((t) => t.bg).filter(Boolean) as string[];
    const topColor = mode(colors);
    const topBg = mode(bgs);
    const tokensPerCard = mean(textShots.map((s) => shotText(s).lines.join(' ').split(/\s+/).length));
    if (captionLike / allText.length > 0.5) {
      add('captions', 'observation', `Burned-in captions: on-screen text matches the spoken words in ${pct(captionLike / allText.length)} of text detections, mostly in the ${mainZone} of frame.`, {evidence: 'OCR text compared with the transcript.'});
      add('captions', 'inference', 'Word-matched captions serve sound-off viewing (a large share of mobile feeds) and double as emphasis.', {confidence: 'high'});
    } else {
      add('typography', 'observation', `Text cards / titles on screen ${pct(textCoverage)} of the runtime, mostly ${mainZone} of frame, about ${r1(tokensPerCard)} words per card.`, {evidence: `OCR across ${textShots.length} shots.`});
    }
    add('typography', 'observation', `Type treatment: ${upperRatio > 0.8 ? 'all caps' : upperRatio > 0.4 ? 'mixed case' : 'sentence case'}, text height ≈ ${pct(median(sizes))} of frame height${topColor ? `, colour ${topColor}${topBg ? ` on ${topBg}` : ''}` : ''}.`, {evidence: 'Box geometry and colour clustering inside OCR regions.'});
    if (upperRatio > 0.8 && tokensPerCard <= 5) add('typography', 'inference', 'Few words per card in heavy caps reads like a headline — each card is one idea, readable in under a second.', {confidence: 'medium'});
  } else {
    add('typography', 'observation', 'No on-screen text detected.', {evidence: a.engines.ocr ? `OCR: ${a.engines.ocr}` : 'OCR was not run.'});
  }

  // ── Framing ──
  const framingTime: Record<string, number> = {};
  for (const s of shots) framingTime[s.framing] = (framingTime[s.framing] ?? 0) + (s.end - s.start);
  const framingSummary = Object.entries(framingTime).sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${pct(v / dur)}`).join(', ');
  add('framing', 'observation', `Framing by screen time: ${framingSummary}. Source aspect ${a.width}×${a.height}.`, {evidence: `Face detection (${a.engines.faces ?? 'OpenCV'}).`});
  if ((framingTime['close-up'] ?? 0) + (framingTime['extreme-close-up'] ?? 0) > dur * 0.4) add('framing', 'inference', 'Predominantly close framing creates intimacy and reads well on a small phone screen.', {confidence: 'medium'});
  if (a.width > a.height && speechLed) add('framing', 'inference', 'Landscape source: for vertical delivery, reframe on the active speaker rather than letterboxing — faces should fill the frame.', {confidence: 'high'});

  // ── Colour ──
  const lumaM = mean(shots.map((s) => s.luma));
  const satM = mean(shots.map((s) => s.saturation));
  const warmM = mean(shots.map((s) => s.warmth));
  const contrastM = mean(shots.map((s) => s.contrast));
  const palette = mode(shots.flatMap((s) => s.palette.slice(0, 2)), 5, true);
  const colorMood = `${lumaM > 0.6 ? 'bright' : lumaM < 0.32 ? 'dark' : 'mid-key'}, ${satM > 0.42 ? 'saturated' : satM < 0.18 ? 'muted' : 'natural'}, ${warmM > 0.12 ? 'warm' : warmM < -0.08 ? 'cool' : 'neutral'}`;
  add('color', 'observation', `Colour: ${colorMood} (mean luma ${r2(lumaM)}, saturation ${r2(satM)}, contrast ${r2(contrastM)}). Recurring palette ${palette.join(' ')}.`, {evidence: 'Per-shot HSV statistics and k-means palettes.'});
  if (lumaM > 0.6 && satM > 0.3) add('color', 'inference', 'High-key, saturated colour signals light, upbeat content before a word is heard.', {confidence: 'low'});
  if (lumaM < 0.32) add('color', 'inference', 'Low-key images feel cinematic or serious; captions need strong contrast to stay legible.', {confidence: 'low'});

  // ── Motion ──
  const motionTime: Record<string, number> = {};
  for (const s of shots) motionTime[s.cameraMotion] = (motionTime[s.cameraMotion] ?? 0) + (s.end - s.start);
  add('motion', 'observation', `On-screen motion: ${Object.entries(motionTime).map(([k, v]) => `${k} ${pct(v / dur)}`).join(', ')}.`, {evidence: 'Mean absolute frame difference per shot.'});

  // ── Transitions ──
  const trCount: Record<string, number> = {};
  for (const s of shots.slice(1)) trCount[s.transitionIn] = (trCount[s.transitionIn] ?? 0) + 1;
  const dominantTransition = Object.entries(trCount).sort((x, y) => y[1] - x[1])[0]?.[0] ?? 'none';
  if (shots.length > 1) {
    add('transitions', 'observation', `Transitions: ${Object.entries(trCount).map(([k, v]) => `${v}× ${k}`).join(', ')}.`, {evidence: 'Gradual-change and luma analysis at boundaries.'});
    if ((trCount['fade-from-white'] ?? 0) >= 2) add('transitions', 'inference', 'Repeated flashes/fades through white act as visual punctuation between beats — a rhythm device, not decoration.', {confidence: 'medium'});
    if ((trCount['cut'] ?? 0) / Math.max(1, shots.length - 1) > 0.8) add('transitions', 'inference', 'Almost all hard cuts: the edit trusts content and rhythm over effects — the modern default for short-form.', {confidence: 'medium'});
  }

  // ── Music, SFX, audio ──
  if (audio) {
    if (audio.lufs !== null) add('audio', 'observation', `Integrated loudness ${audio.lufs} LUFS${audio.truePeakDb !== null ? `, true peak ${audio.truePeakDb} dBTP` : ''}.`, {evidence: 'EBU R128 (ffmpeg ebur128).'});
    if (musicPresent) {
      add('music', 'observation', `Music bed likely present (${pct(music)} average music likelihood)${audio.tempo ? `, tempo ≈ ${audio.tempo} BPM` : ''}.`, {evidence: 'Spectral heuristics + onset autocorrelation. Estimate, not identification.', confidence: 'medium'});
      for (const c of audio.musicChanges.slice(0, 4)) {
        const nearCut = cutsTimes.find((x) => Math.abs(x - c) < 0.4);
        add('music', 'observation', `Music change at ${tc(c)}${nearCut !== undefined ? `, aligned with a cut at ${tc(nearCut)}` : ''}.`, {time: [c, c + 0.5]});
      }
      if (cutsOnBeatPct !== null) {
        add('music', 'observation', `${pct(cutsOnBeatPct)} of cuts land within 100 ms of a detected beat.`, {evidence: `${cutsTimes.length} cuts vs beat grid.`});
        if (cutsOnBeatPct > 0.55) add('music', 'inference', 'Cutting on the beat makes the edit feel inevitable — motion and sound reinforce each other.', {confidence: 'medium'});
      }
    } else if (speechLed) {
      add('music', 'observation', 'No clear music bed — the soundtrack is predominantly voice.', {evidence: 'Music likelihood low.', confidence: 'medium'});
    }
    if (audio.hits.length) add('sound-effects', 'observation', `Strong transients (possible hits / sound effects) at ${audio.hits.slice(0, 5).map(tc).join(', ')}.`, {evidence: 'Top 3% spectral-flux peaks. These may also be musical accents.', confidence: 'low'});
  }

  // ── B-roll ──
  if (speechLed) {
    const faceless = shots.filter((s) => s.faceCount === 0 && words.some((w) => w.start >= s.start && w.start < s.end));
    const cover = faceless.reduce((t, s) => t + (s.end - s.start), 0) / dur;
    if (cover > 0.05) {
      add('b-roll', 'observation', `B-roll over voice: ${pct(cover)} of runtime shows no face while speech continues (${faceless.length} shots).`);
      add('b-roll', 'inference', 'Cutaways illustrate the words and hide jump cuts, keeping a talking-head piece visually alive.', {confidence: 'medium'});
    } else {
      add('b-roll', 'observation', 'No B-roll: the speaker stays on screen throughout.');
    }
  }

  // ── Pattern interrupts ──
  const interrupts: number[] = [];
  for (let i = 3; i < shots.length; i++) {
    const prev = shots.slice(i - 3, i);
    const prevLen = median(prev.map((s) => s.end - s.start));
    const s = shots[i];
    const lumaJump = Math.abs(s.luma - shots[i - 1].luma);
    if ((s.end - s.start) < prevLen * 0.45 || lumaJump > 0.38) interrupts.push(s.start);
  }
  for (const t of interrupts.slice(0, 5)) add('pattern-interrupt', 'observation', `Pattern interrupt at ${tc(t)} (abrupt change in shot length or brightness).`, {time: [t, t + 0.5]});
  if (interrupts.length) add('pattern-interrupt', 'inference', 'Breaking an established rhythm re-captures drifting attention — useful roughly every 5–10 s in short-form.', {confidence: 'low'});

  // ── CTA / ending ──
  const tail = shots.filter((s) => s.start >= dur * 0.75);
  const tailText = tail.flatMap((s) => shotText(s).lines).join(' / ');
  const tailSpeech = textInWindow(words, dur * 0.75, dur + 1);
  let endingType = 'none';
  if (CTA_WORDS.test(tailText) || CTA_WORDS.test(tailSpeech)) {
    endingType = CTA_WORDS.test(tailText) ? 'cta-card' : 'spoken-cta';
    add('cta', 'observation', `Call to action near the end: ${tailText ? `on screen “${tailText.slice(0, 80)}”` : ''}${tailText && tailSpeech ? '; ' : ''}${CTA_WORDS.test(tailSpeech) ? `spoken “${tailSpeech.slice(0, 80)}”` : ''}.`, {time: [dur * 0.75, dur]});
    add('cta', 'inference', 'A single, specific ask at the end converts attention into action without interrupting the story.', {confidence: 'medium'});
  } else if (tailText) {
    endingType = 'title-card';
    add('cta', 'observation', `Ends on a title card: “${tailText.slice(0, 80)}”.`, {time: [tail[0]?.start ?? dur * 0.8, dur]});
  }
  if (shots.length > 2 && shots[0].palette[0] && shots[shots.length - 1].palette[0] === shots[0].palette[0]) {
    if (endingType === 'none') endingType = 'loop';
    add('structure', 'observation', 'Last shot shares the first shot\'s dominant colour — possible loop or bookend.', {confidence: 'low'});
  }

  // ── Story beats ──
  const beats: StoryBeat[] = [];
  const thumbAt = (t: number) => shots.find((s) => t >= s.start && t < s.end)?.thumbUrl;
  beats.push({id: 'beat-hook', role: 'hook', start: 0, end: hookEnd, label: 'Hook', thumbUrl: thumbAt(0.2), insights: hookIds});
  const ctaStart = endingType === 'cta-card' || endingType === 'title-card' ? (tail.find((s) => shotText(s).lines.length)?.start ?? dur * 0.85) : dur * 0.88;
  const bodyStart = hookEnd;
  const bodyEnd = Math.max(bodyStart, ctaStart);
  // payoff: highest-energy region in the last 40% of the body
  let payoffT = bodyStart + (bodyEnd - bodyStart) * 0.75;
  if (audio?.rmsDb.length) {
    let best = -Infinity;
    for (let i = Math.floor((bodyStart + (bodyEnd - bodyStart) * 0.6) * 10); i < Math.floor(bodyEnd * 10); i++) {
      const v = mean(audio.rmsDb.slice(i, i + 10)) + (a.series.motion[Math.floor(i / 10 * a.sampleFps)] ?? 0) * 60;
      if (v > best) { best = v; payoffT = i / 10; }
    }
  }
  const setupEnd = bodyStart + (bodyEnd - bodyStart) * 0.35;
  if (setupEnd - bodyStart > 0.5) beats.push({id: 'beat-setup', role: 'setup', start: bodyStart, end: setupEnd, label: 'Setup', thumbUrl: thumbAt(bodyStart + 0.2), insights: []});
  const payoffStart = Math.max(setupEnd, payoffT - 1.5);
  if (payoffStart - setupEnd > 0.5) beats.push({id: 'beat-build', role: 'build', start: setupEnd, end: payoffStart, label: 'Build', thumbUrl: thumbAt(setupEnd + 0.2), insights: insights.filter((i) => i.category === 'pacing').map((i) => i.id)});
  if (bodyEnd - payoffStart > 0.4) beats.push({id: 'beat-payoff', role: 'payoff', start: payoffStart, end: bodyEnd, label: 'Payoff', thumbUrl: thumbAt(payoffT), insights: []});
  for (const t of interrupts.slice(0, 4)) beats.push({id: `beat-int-${t}`, role: 'pattern-interrupt', start: t, end: Math.min(dur, t + 0.6), label: 'Interrupt', thumbUrl: thumbAt(t + 0.1), insights: insights.filter((i) => i.category === 'pattern-interrupt' && i.time?.[0] === t).map((i) => i.id)});
  if (dur - ctaStart > 0.3) beats.push({id: 'beat-cta', role: endingType.includes('cta') ? 'cta' : 'ending', start: ctaStart, end: dur, label: endingType.includes('cta') ? 'Call to action' : 'Ending', thumbUrl: thumbAt(ctaStart + 0.2), insights: insights.filter((i) => i.category === 'cta').map((i) => i.id)});
  beats.sort((x, y) => x.start - y.start);

  const hookTypeName = firstLines.lines.length && !hookSpeech ? 'text-card' : hookSpeech ? hookType.type : firstShot.faceCount ? 'face' : 'visual';
  const features: ReferenceFeatures = {
    hookType: hookTypeName,
    textInHook: firstLines.lines.length > 0,
    faceInFirstSecond: firstShot.faceCount > 0,
    firstCutAt: firstCut,
    cutsPerMinute: r1(cutsPerMinute),
    avgShotLen: r2(avgShot),
    durationBucket: dur < 15 ? '<15s' : dur < 35 ? '15–35s' : dur < 65 ? '35–65s' : dur < 180 ? '1–3min' : '3min+',
    captionPosition: allText.length ? (mode(allText.map((t) => vertZone(t.box.y + t.box.h / 2))) as ReferenceFeatures['captionPosition']) : 'none',
    textCase: allText.length ? (allText.map((t) => t.text).join('') === allText.map((t) => t.text).join('').toUpperCase() ? 'upper' : 'mixed') : 'none',
    musicPresent,
    tempoBucket: musicPresent && audio?.tempo ? (audio.tempo < 90 ? '<90 BPM' : audio.tempo < 120 ? '90–120 BPM' : '120+ BPM') : 'n/a',
    cutsOnBeat: (cutsOnBeatPct ?? 0) > 0.55,
    speechLed,
    endingType,
    dominantTransition,
    colorMood,
    patternInterrupts: interrupts.length,
  };

  const summary = [
    `${r1(dur)} s ${speechLed ? 'speech-led' : musicPresent ? 'music-driven' : 'visual'} edit`,
    `${shots.length} shots (avg ${r2(avgShot)} s)`,
    textCoverage > 0.2 ? `text on screen ${pct(textCoverage)} of the time` : null,
    musicPresent && audio?.tempo ? `~${Math.round(audio.tempo)} BPM` : null,
    endingType !== 'none' ? `ends with ${endingType.replace('-', ' ')}` : null,
  ].filter(Boolean).join(' · ');

  return {
    assetId: a.assetId,
    createdAt: new Date().toISOString(),
    summary,
    stats: {
      duration: dur, shotCount: shots.length, avgShotLen: r2(avgShot), medianShotLen: r2(medShot), cutsPerMinute: r1(cutsPerMinute),
      firstCutAt: firstCut, lufs: audio?.lufs ?? null, tempo: musicPresent ? audio?.tempo ?? null : null, cutsOnBeatPct,
      textOnScreenPct: r2(textCoverage), faceOnScreenPct: r2(faceCoverage), speechRatio: r2(speechSec / dur), wordsPerMinute: wpm ? Math.round(wpm) : null,
    },
    pacing,
    beats,
    insights,
    features,
  };

  function mode<T>(xs: T[], k?: number, list?: false): T | undefined;
  function mode<T>(xs: T[], k: number, list: true): T[];
  function mode<T>(xs: T[], k = 1, list = false): T | T[] | undefined {
    const c = new Map<T, number>();
    for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
    const sorted = [...c.entries()].sort((x, y) => y[1] - x[1]).map((e) => e[0]);
    return list ? sorted.slice(0, k) : sorted[0];
  }
}
