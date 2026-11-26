// Edit recipes: a structured, editable spec of an edit's craft — NOT its content.
// A recipe describes timing, structure, typography and sound so it can be applied
// to your own footage with original words, graphics and music.
import type {Aspect, Breakdown, MusicMood, Recipe, RecipeSection, SectionRole, TransitionKind, LookId, CaptionStyleId} from '../types';
import {uid} from '../timeline';

const clampRange = (a: number, b: number): [number, number] => [Math.round(a * 10) / 10, Math.round(Math.max(a + 0.3, b) * 10) / 10];

export function recipeFromBreakdown(b: Breakdown, name: string, meta: {width: number; height: number; assetId: string; sourceUrl?: string}): Recipe {
  const now = new Date().toISOString();
  const f = b.features;
  const aspect: Aspect = meta.height > meta.width * 1.2 ? '9:16' : Math.abs(meta.height - meta.width) < meta.width * 0.1 ? '1:1' : '16:9';
  const dur = b.stats.duration;
  const hookBeat = b.beats.find((x) => x.role === 'hook');
  const roleMap: Record<string, SectionRole> = {hook: 'hook', setup: 'context', build: 'build', 'pattern-interrupt': 'pattern-interrupt', payoff: 'payoff', cta: 'cta', ending: 'ending'};
  const dominantTr: TransitionKind = f.dominantTransition.includes('white') ? 'dip-to-white' : f.dominantTransition.includes('black') ? 'dip-to-black' : f.dominantTransition === 'dissolve' ? 'crossfade' : 'cut';
  const shotLen = Math.max(0.6, b.stats.medianShotLen);

  const sections: RecipeSection[] = b.beats
    .filter((x) => x.role !== 'pattern-interrupt')
    .map((beat) => {
      const len = beat.end - beat.start;
      const role = roleMap[beat.role] ?? 'point';
      return {
        id: uid('sec'),
        role,
        label: beat.label,
        durationRange: clampRange(len * 0.75, len * 1.25),
        shotLengthRange: clampRange(Math.max(0.4, shotLen * 0.6), Math.min(len, shotLen * 1.6)),
        guidance: sectionGuidance(role, b),
        broll: role === 'build' || role === 'context' ? !f.faceInFirstSecond || f.speechLed : false,
        captions: f.speechLed,
        motion: role === 'hook' ? 'punch-in' : role === 'build' && b.stats.cutsPerMinute > 25 ? 'dynamic' : f.speechLed ? 'punch-in' : 'slow-push',
        transitionIn: role === 'hook' ? 'cut' : role === 'cta' || role === 'ending' ? (dominantTr === 'cut' ? 'crossfade' : dominantTr) : dominantTr,
        onScreenText: role === 'hook' && f.textInHook ? '{{hook_title}}' : role === 'cta' ? '{{cta}}' : undefined,
      };
    });
  // Interior interrupt markers become guidance on the build section
  const interrupts = b.beats.filter((x) => x.role === 'pattern-interrupt').length;
  const build = sections.find((s) => s.role === 'build');
  if (build && interrupts) build.guidance += ` Reference breaks rhythm ${interrupts}× — add one pattern interrupt (punch-in, B-roll or a beat of silence) every 5–8 s.`;

  const capStyle: CaptionStyleId = f.textCase === 'upper' ? 'karaoke-pill' : f.speechLed ? 'bold-pop' : 'clean-box';
  const mood: MusicMood = !f.musicPresent ? (f.speechLed ? 'warm-lofi' : 'calm-pulse') : (b.stats.tempo ?? 100) >= 120 ? 'driving' : (b.stats.tempo ?? 100) >= 95 ? 'calm-pulse' : 'warm-lofi';
  const look: LookId = f.colorMood.startsWith('bright') && f.colorMood.includes('saturated') ? 'punchy' : f.colorMood.includes('warm') ? 'warm-film' : f.colorMood.includes('cool') ? 'cool-tech' : f.colorMood.includes('muted') ? 'muted-editorial' : 'clean';

  return {
    id: uid('rcp'),
    name,
    createdAt: now,
    updatedAt: now,
    provenance: {source: 'reference', detail: `Derived from measured analysis of "${name.replace(/ recipe$/i, '')}"; interpretation by the heuristic engine.`},
    sources: [{assetId: meta.assetId, name, kind: 'reference', url: meta.sourceUrl}],
    notes: `Structure and craft only — no footage, music or graphics from the reference are reused. ${b.summary}.`,
    format: {aspect, durationRange: clampRange(dur * 0.8, dur * 1.2)},
    hook: {
      durationRange: clampRange(Math.max(1, (hookBeat ? hookBeat.end - hookBeat.start : 3) * 0.8), (hookBeat ? hookBeat.end - hookBeat.start : 3) * 1.2),
      visual: f.hookType === 'text-card' ? 'text-card' : f.faceInFirstSecond ? 'face-close-up' : f.hookType === 'question' ? 'question' : 'cold-open',
      textOnScreen: f.textInHook,
      spokenPattern: f.hookType === 'question' ? 'Open with a question your video answers.' : f.hookType === 'imperative' ? 'Open with a direct instruction to the viewer ("Look…", "Stop…").' : f.hookType === 'exclamation' ? 'Start mid-moment at peak emotion; skip the greeting.' : f.hookType === 'text-card' ? 'Let a short text card state the premise; no greeting.' : 'Lead with your strongest line — move it to the front if needed.',
      firstCutBy: Math.max(0.6, Math.min(3, f.firstCutAt ?? 2.5)),
    },
    sections,
    captions: {enabled: f.speechLed, style: capStyle, position: f.captionPosition === 'top' ? 'upper' : f.captionPosition === 'middle' ? 'center' : 'lower', maxWords: capStyle === 'karaoke-pill' ? 3 : 4, case: f.textCase === 'upper' ? 'upper' : 'sentence', highlightActiveWord: true},
    typography: {titleStyle: f.textCase === 'upper' ? 'statement' : 'editorial', case: f.textCase === 'upper' ? 'upper' : 'sentence', accent: '#FFD43B'},
    pacing: {targetShotLen: Math.round(shotLen * 10) / 10, jumpCutPunchIn: f.speechLed, removeSilencesOver: (b.stats.wordsPerMinute ?? 150) > 170 ? 0.22 : 0.35, removeFillers: true},
    audio: {music: f.musicPresent || !f.speechLed, musicMood: mood, musicLevelDb: f.speechLed ? -24 : -14, duckUnderVoice: true, sfx: b.insights.some((i) => i.category === 'sound-effects') ? 'section-changes' : 'sparse', loudnessTarget: -14},
    color: {look, notes: `Reference colour: ${f.colorMood}.`},
    ending: {type: f.endingType === 'cta-card' || f.endingType === 'title-card' ? 'cta-card' : f.endingType === 'loop' ? 'loop' : f.endingType === 'spoken-cta' ? 'payoff-hold' : 'cta-card', ctaText: '', holdSec: 1.6},
  };
}

function sectionGuidance(role: SectionRole, b: Breakdown): string {
  const s = b.stats;
  switch (role) {
    case 'hook': return `Land the premise by ${Math.min(3, (s.firstCutAt ?? 2.5) + 0.5).toFixed(1)} s. ${b.features.textInHook ? 'Pair it with a 3–6 word on-screen title.' : 'Open on your most expressive moment.'}`;
    case 'context': return 'One or two lines of context — who, what, why it matters. Cut anything the viewer can infer.';
    case 'build': return `Escalate: tighten shots toward ~${s.medianShotLen.toFixed(1)} s and raise energy each beat.`;
    case 'payoff': return 'Deliver the answer / punchline / result. Give it a beat of air before moving on.';
    case 'cta': return 'One specific ask (follow, comment a word, watch part two). Hold it long enough to read twice.';
    case 'ending': return 'End cleanly — or loop back to the opening image for rewatch value.';
    default: return 'Make one point per shot.';
  }
}

/** Built-in recipes — craft defaults, labelled as presets (not derived from anyone's video). */
export function presetRecipes(): Recipe[] {
  const now = new Date().toISOString();
  const sec = (role: SectionRole, label: string, d: [number, number], sl: [number, number], guidance: string, extra: Partial<RecipeSection> = {}): RecipeSection => ({
    id: uid('sec'), role, label, durationRange: d, shotLengthRange: sl, guidance, broll: false, captions: true, motion: 'punch-in', transitionIn: 'cut', ...extra,
  });
  const base = (id: string, name: string, notes: string, partial: Partial<Recipe>): Recipe => ({
    id, name, createdAt: now, updatedAt: now, provenance: {source: 'heuristic', detail: 'Built-in preset based on common short-form editing craft.'},
    sources: [{name: 'Built-in preset', kind: 'preset'}], notes,
    format: {aspect: '9:16', durationRange: [20, 40]},
    hook: {durationRange: [1.5, 3], visual: 'cold-open', textOnScreen: true, spokenPattern: 'Lead with the strongest line.', firstCutBy: 2},
    sections: [],
    captions: {enabled: true, style: 'bold-pop', position: 'lower', maxWords: 3, case: 'sentence', highlightActiveWord: true},
    typography: {titleStyle: 'statement', case: 'sentence', accent: '#FFD43B'},
    pacing: {targetShotLen: 2.2, jumpCutPunchIn: true, removeSilencesOver: 0.3, removeFillers: true},
    audio: {music: true, musicMood: 'warm-lofi', musicLevelDb: -24, duckUnderVoice: true, sfx: 'sparse', loudnessTarget: -14},
    color: {look: 'clean', notes: ''},
    ending: {type: 'cta-card', ctaText: '', holdSec: 1.6},
    ...partial,
  });
  return [
    base('preset-talking-punch', 'Talking Head · Punch-in', 'Cold open on the best line, jump cuts disguised with alternating punch-ins, bold captions, quiet lo-fi bed.', {
      sections: [
        sec('hook', 'Cold open', [1.5, 3.5], [1.5, 3.5], 'Strongest line first, with a 3–6 word title.', {onScreenText: '{{hook_title}}'}),
        sec('context', 'Context', [3, 8], [1.5, 3], 'Who / what / why — one breath.'),
        sec('point', 'Main points', [8, 20], [1.2, 2.6], 'One idea per cut; punch in on emphasis.', {broll: true}),
        sec('payoff', 'Payoff', [2, 6], [2, 4], 'The line people will quote. Let it breathe.', {motion: 'slow-push'}),
        sec('cta', 'CTA', [1.5, 2.5], [1.5, 2.5], 'One specific ask.', {transitionIn: 'crossfade', onScreenText: '{{cta}}'}),
      ],
    }),
    base('preset-explainer', 'Educational Explainer', 'Promise → numbered points with chapter titles → recap. Calm pacing, clean captions.', {
      format: {aspect: '9:16', durationRange: [30, 60]},
      hook: {durationRange: [2, 4], visual: 'question', textOnScreen: true, spokenPattern: 'State the question the video answers.', firstCutBy: 3},
      captions: {enabled: true, style: 'clean-box', position: 'lower', maxWords: 6, case: 'sentence', highlightActiveWord: false},
      typography: {titleStyle: 'editorial', case: 'sentence', accent: '#7DD3FC'},
      pacing: {targetShotLen: 3.2, jumpCutPunchIn: true, removeSilencesOver: 0.4, removeFillers: true},
      audio: {music: true, musicMood: 'calm-pulse', musicLevelDb: -26, duckUnderVoice: true, sfx: 'section-changes', loudnessTarget: -14},
      sections: [
        sec('hook', 'Question', [2, 4], [2, 4], 'Ask the question; promise a clear answer.', {onScreenText: '{{hook_title}}'}),
        sec('point', 'Point 1', [5, 12], [2.5, 4], 'Chapter title on screen.', {transitionIn: 'crossfade', broll: true}),
        sec('point', 'Point 2', [5, 12], [2.5, 4], 'Chapter title on screen.', {transitionIn: 'crossfade', broll: true}),
        sec('payoff', 'Recap', [3, 8], [3, 5], 'Summarise in one sentence.', {motion: 'slow-push'}),
        sec('cta', 'CTA', [1.5, 2.5], [1.5, 2.5], 'Point to the next lesson.', {onScreenText: '{{cta}}'}),
      ],
    }),
    base('preset-highlights', 'Gaming / Action Highlights', 'Peak moments only, cut on the beat of a driving bed, punchy colour, fit-with-blur to keep the HUD.', {
      format: {aspect: '9:16', durationRange: [15, 35]},
      hook: {durationRange: [1, 2.5], visual: 'action', textOnScreen: true, spokenPattern: 'Start on the biggest moment.', firstCutBy: 1.5},
      captions: {enabled: true, style: 'karaoke-pill', position: 'center', maxWords: 3, case: 'upper', highlightActiveWord: true},
      pacing: {targetShotLen: 1.4, jumpCutPunchIn: false, removeSilencesOver: 0.5, removeFillers: true},
      audio: {music: true, musicMood: 'driving', musicLevelDb: -14, duckUnderVoice: true, sfx: 'section-changes', loudnessTarget: -14},
      color: {look: 'punchy', notes: ''},
      sections: [
        sec('hook', 'Biggest moment', [1, 2.5], [1, 2.5], 'Open on the peak.', {onScreenText: '{{hook_title}}', motion: 'dynamic'}),
        sec('build', 'Run-up', [6, 18], [0.8, 2], 'Escalating clips on the beat.', {motion: 'dynamic'}),
        sec('payoff', 'Clutch / finale', [2, 6], [2, 4], 'Let the best play run.', {motion: 'slow-push'}),
        sec('cta', 'Outro', [1.2, 2], [1.2, 2], 'Follow for more.', {transitionIn: 'dip-to-black', onScreenText: '{{cta}}'}),
      ],
    }),
    base('preset-event', 'Event Recap', 'Atmosphere → people → highlight → title card. Beat-synced, varied shots, warm film look.', {
      format: {aspect: '9:16', durationRange: [20, 45]},
      hook: {durationRange: [1.5, 3], visual: 'action', textOnScreen: true, spokenPattern: 'Open on the most atmospheric shot with the event name.', firstCutBy: 1.5},
      captions: {enabled: true, style: 'editorial-reveal', position: 'lower', maxWords: 4, case: 'sentence', highlightActiveWord: true},
      typography: {titleStyle: 'editorial', case: 'sentence', accent: '#FDBA74'},
      pacing: {targetShotLen: 1.6, jumpCutPunchIn: false, removeSilencesOver: 0.5, removeFillers: true},
      audio: {music: true, musicMood: 'calm-pulse', musicLevelDb: -12, duckUnderVoice: true, sfx: 'none', loudnessTarget: -14},
      color: {look: 'warm-film', notes: ''},
      sections: [
        sec('hook', 'Atmosphere', [1.5, 3], [1.5, 3], 'Wide establishing shot + event title.', {onScreenText: '{{hook_title}}', motion: 'slow-push'}),
        sec('build', 'Moments', [10, 25], [0.9, 2], 'Vary scale: wide, detail, faces.', {motion: 'dynamic'}),
        sec('payoff', 'Peak', [3, 6], [2, 4], 'The emotional high point.'),
        sec('ending', 'Title card', [1.5, 3], [1.5, 3], 'Date, place, thank-you.', {transitionIn: 'dip-to-black', onScreenText: '{{cta}}'}),
      ],
    }),
  ];
}
