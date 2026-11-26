// ─────────────────────────────────────────────────────────────────────────────
// Ultimate Video Editor — shared project model.
// One model drives the editor UI, the live preview, the final render, the cut
// engine and the tests. All times are in SECONDS (timeline or source time);
// the composition converts to frames.
// ─────────────────────────────────────────────────────────────────────────────

/** Where a piece of content or a decision came from. Shown everywhere in the UI. */
export type ProvenanceSource =
  | 'user-file' // your imported media / script / brand assets
  | 'reference' // observed in a reference video you analyzed
  | 'analytics' // measured platform analytics (connected account or imported CSV)
  | 'model' // suggestion from the Claude creative model
  | 'heuristic' // suggestion from the built-in rule-based creative engine
  | 'human' // you made or changed it
  | 'generated-asset' // original media synthesized by this app (SFX, music beds)
  | 'placeholder'; // a clearly-labelled stand-in that needs real media

export interface Provenance {
  source: ProvenanceSource;
  /** Human readable detail, e.g. "Recipe: Trailer cadence · hook section". */
  detail?: string;
  /** Set once a person edits an AI-created item. Regeneration never touches these. */
  humanEdited?: boolean;
  editedAt?: string;
}

export type Aspect = '9:16' | '1:1' | '16:9' | '4:5';
export type Platform = 'instagram-reels' | 'youtube-shorts' | 'youtube';
export type ContentType = 'talking-head' | 'gaming' | 'event-recap' | 'educational' | 'repurpose';

// ── Assets ───────────────────────────────────────────────────────────────────

export type AssetKind = 'video' | 'audio' | 'image' | 'script' | 'brand';
export type AssetOrigin = 'user-file' | 'reference' | 'generated' | 'sample';
export type JobState = 'none' | 'queued' | 'running' | 'done' | 'error';

export interface Filmstrip {
  url: string;
  frames: number;
  interval: number; // seconds between frames
  tileWidth: number;
  tileHeight: number;
  columns: number;
}

export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  originalName: string;
  /** Path relative to the data dir. */
  file: string;
  url: string;
  proxyUrl?: string;
  thumbnailUrl?: string;
  filmstrip?: Filmstrip;
  waveform?: number[]; // normalized peaks, 20 per second
  enhancedAudioUrl?: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
  size: number;
  createdAt: string;
  origin: AssetOrigin;
  /** e.g. "CC-BY 3.0 (c) Blender Foundation" — shown in the media bin and export checks. */
  license?: string;
  attribution?: string;
  sourceUrl?: string;
  tags: string[];
  analysis: {state: JobState; error?: string; updatedAt?: string; transcript?: boolean};
  /** For script assets: the raw text. */
  text?: string;
}

// ── Raw analysis (extracted by the Python worker; all MEASURED) ─────────────

export interface Box {x: number; y: number; w: number; h: number} // normalized 0..1

export interface TranscriptWord {
  w: string;
  start: number;
  end: number;
  p: number; // model confidence 0..1
}

export interface Transcript {
  engine: string;
  language: string;
  words: TranscriptWord[];
  segments: {start: number; end: number; text: string}[];
  /** True once a person corrected words. */
  edited?: boolean;
}

export interface ShotAnalysis {
  index: number;
  start: number;
  end: number;
  thumbUrl: string;
  luma: number; // 0..1
  saturation: number; // 0..1
  contrast: number; // 0..1 (luma std)
  warmth: number; // -1 (cool) .. 1 (warm)
  palette: string[]; // hex
  motion: number; // 0..1 mean frame difference
  cameraMotion: 'static' | 'moving' | 'dynamic';
  faceCount: number;
  faceArea: number; // largest face area fraction
  framing: 'none' | 'wide' | 'medium' | 'close-up' | 'extreme-close-up';
  text: OcrItem[];
  transitionIn: 'cut' | 'dissolve' | 'fade-from-black' | 'fade-from-white' | 'start';
}

export interface OcrItem {text: string; box: Box; conf: number; t: number; color?: string | null; bg?: string | null}

export interface FaceSample {
  t: number;
  faces: (Box & {score: number; activity: number; track?: number})[];
}

export interface AudioAnalysis {
  rmsDb: number[]; // 10 Hz
  lufs: number | null; // integrated loudness
  truePeakDb: number | null;
  peakDb: number;
  silences: {start: number; end: number}[];
  onsets: number[];
  beats: number[];
  tempo: number | null;
  /** 1 Hz music likelihood 0..1 (spectral heuristics) */
  musicLikelihood: number[];
  speechRatio: number;
  /** Large timbral/energy changes — likely music changes or drops */
  musicChanges: number[];
  /** Short percussive events away from speech — likely sound effects / hits */
  hits: number[];
}

export interface RawAnalysis {
  version: number;
  assetId: string;
  createdAt: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  sampleFps: number;
  series: {t: number[]; motion: number[]; luma: number[]; saturation: number[]};
  shots: ShotAnalysis[];
  faces: FaceSample[];
  audio: AudioAnalysis | null;
  transcript: Transcript | null;
  engines: Record<string, string>;
}

// ── Reference breakdown (interpreted) ────────────────────────────────────────

export type InsightCategory =
  | 'cuts' | 'pacing' | 'hook-visual' | 'hook-spoken' | 'captions' | 'typography' | 'framing'
  | 'color' | 'sound-effects' | 'music' | 'motion' | 'transitions' | 'b-roll'
  | 'pattern-interrupt' | 'cta' | 'structure' | 'audio';

export interface Insight {
  id: string;
  category: InsightCategory;
  /** observation = measured from the file. inference = interpretation of why it may work. */
  kind: 'observation' | 'inference';
  text: string;
  evidence?: string;
  time?: [number, number];
  confidence?: 'low' | 'medium' | 'high';
  source: 'measured' | 'heuristic' | 'model';
}

export type BeatRole = 'hook' | 'setup' | 'build' | 'pattern-interrupt' | 'payoff' | 'cta' | 'ending';

export interface StoryBeat {
  id: string;
  role: BeatRole;
  start: number;
  end: number;
  label: string;
  thumbUrl?: string;
  insights: string[]; // insight ids
}

export interface Breakdown {
  assetId: string;
  createdAt: string;
  summary: string;
  stats: {
    duration: number;
    shotCount: number;
    avgShotLen: number;
    medianShotLen: number;
    cutsPerMinute: number;
    firstCutAt: number | null;
    lufs: number | null;
    tempo: number | null;
    cutsOnBeatPct: number | null;
    textOnScreenPct: number;
    faceOnScreenPct: number;
    speechRatio: number;
    wordsPerMinute: number | null;
  };
  pacing: {t: number; cuts: number}[];
  beats: StoryBeat[];
  insights: Insight[];
  features: ReferenceFeatures;
}

/** Normalized features used by the Trend Lab to find recurring components. */
export interface ReferenceFeatures {
  hookType: string;
  textInHook: boolean;
  faceInFirstSecond: boolean;
  firstCutAt: number | null;
  cutsPerMinute: number;
  avgShotLen: number;
  durationBucket: string;
  captionPosition: 'none' | 'top' | 'middle' | 'bottom' | 'mixed';
  textCase: 'none' | 'upper' | 'mixed';
  musicPresent: boolean;
  tempoBucket: string;
  cutsOnBeat: boolean;
  speechLed: boolean;
  endingType: string;
  dominantTransition: string;
  colorMood: string;
  patternInterrupts: number;
}

// ── Edit recipe ──────────────────────────────────────────────────────────────

export type TransitionKind = 'cut' | 'crossfade' | 'dip-to-black' | 'dip-to-white' | 'push';
export type MotionKind = 'static' | 'punch-in' | 'slow-push' | 'dynamic';
export type SectionRole = 'hook' | 'context' | 'point' | 'build' | 'pattern-interrupt' | 'payoff' | 'cta' | 'ending';

export interface RecipeSection {
  id: string;
  role: SectionRole;
  label: string;
  durationRange: [number, number];
  shotLengthRange: [number, number];
  guidance: string;
  broll: boolean;
  captions: boolean;
  motion: MotionKind;
  transitionIn: TransitionKind;
  onScreenText?: string; // template text, e.g. "{{hook}}"
}

export interface Recipe {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  provenance: Provenance;
  sources: {assetId?: string; name: string; kind: 'reference' | 'trend-pattern' | 'preset'; url?: string}[];
  notes: string;
  format: {aspect: Aspect; durationRange: [number, number]};
  hook: {
    durationRange: [number, number];
    visual: 'cold-open' | 'face-close-up' | 'text-card' | 'result-first' | 'question' | 'action';
    textOnScreen: boolean;
    spokenPattern: string;
    firstCutBy: number;
  };
  sections: RecipeSection[];
  captions: {enabled: boolean; style: CaptionStyleId; position: 'lower' | 'center' | 'upper'; maxWords: number; case: 'sentence' | 'upper'; highlightActiveWord: boolean};
  typography: {titleStyle: TitleStyleId; case: 'sentence' | 'upper'; accent: string};
  pacing: {targetShotLen: number; jumpCutPunchIn: boolean; removeSilencesOver: number; removeFillers: boolean};
  audio: {music: boolean; musicMood: MusicMood; musicLevelDb: number; duckUnderVoice: boolean; sfx: 'none' | 'sparse' | 'section-changes'; loudnessTarget: number};
  color: {look: LookId; notes: string};
  ending: {type: 'cta-card' | 'loop' | 'question' | 'payoff-hold' | 'none'; ctaText: string; holdSec: number};
}

// ── Timeline ────────────────────────────────────────────────────────────────

export interface Keyframe<T> {t: number; value: T; ease?: 'linear' | 'ease' | 'hold'}
export interface Framing {x: number; y: number; zoom: number} // focus point in source (0..1), zoom >= 1

export interface ColorAdjust {
  exposure: number; // -1..1
  contrast: number; // -1..1
  saturation: number; // -1..1
  temperature: number; // -1 (cool) .. 1 (warm)
  vignette: number; // 0..1
}

export type LookId = 'none' | 'clean' | 'warm-film' | 'cool-tech' | 'punchy' | 'muted-editorial' | 'noir';
export type MusicMood = 'none' | 'calm-pulse' | 'driving' | 'warm-lofi' | 'tension';

interface ItemBase {
  id: string;
  start: number; // timeline seconds
  duration: number; // timeline seconds
  provenance: Provenance;
  label?: string;
  /** Section in the recipe this item belongs to (for regenerate & inspection). */
  sectionId?: string;
  /** Link back to the engine's source material (line group / take) for section regeneration. */
  engineRef?: {group: string; take: number; unit: string; role?: string};
}

export interface VideoItem extends ItemBase {
  type: 'video';
  assetId: string;
  in: number; // source seconds
  speed: number;
  fit: 'cover' | 'contain' | 'contain-blur';
  framing: Keyframe<Framing>[]; // t relative to item start (timeline seconds)
  color: ColorAdjust;
  opacity: number;
  volumeDb: number;
  muted: boolean;
  enhanceVoice: boolean;
  fadeIn: number; // audio fade seconds
  fadeOut: number;
  transitionIn?: {kind: TransitionKind; duration: number};
}

export interface ImageItem extends ItemBase {
  type: 'image';
  assetId: string;
  fit: 'cover' | 'contain';
  framing: Keyframe<Framing>[];
  opacity: number;
  transitionIn?: {kind: TransitionKind; duration: number};
}

export type TextTemplate = 'title' | 'lower-third' | 'callout' | 'cta' | 'chapter' | 'kicker';
export type TextAnim = 'none' | 'fade' | 'rise' | 'pop' | 'wipe' | 'type';
export type TitleStyleId = 'statement' | 'editorial' | 'boxed' | 'outline' | 'minimal';

export interface TextStyle {
  preset: TitleStyleId;
  fontFamily: string;
  fontWeight: number;
  fontSize: number; // fraction of canvas width
  color: string;
  accent: string;
  background: string; // 'transparent' or color
  uppercase: boolean;
  letterSpacing: number; // em
  align: 'left' | 'center' | 'right';
  shadow: boolean;
}

export interface TextItem extends ItemBase {
  type: 'text';
  template: TextTemplate;
  text: string;
  subtext?: string;
  style: TextStyle;
  position: {x: number; y: number}; // anchor, normalized canvas coords
  maxWidth: number; // fraction of canvas width
  animIn: TextAnim;
  animOut: TextAnim;
  animDuration: number;
}

export interface AudioItem extends ItemBase {
  type: 'audio';
  assetId: string;
  in: number;
  role: 'music' | 'sfx' | 'voice';
  volumeDb: number;
  fadeIn: number;
  fadeOut: number;
  duck: boolean; // duck under speech
  duckDb: number;
}

export interface PlaceholderItem extends ItemBase {
  type: 'placeholder';
  kind: 'b-roll' | 'graphic' | 'music' | 'sfx';
  description: string;
  includeInRender: boolean;
}

export type TimelineItem = VideoItem | ImageItem | TextItem | AudioItem | PlaceholderItem;
export type TrackKind = 'video' | 'overlay' | 'text' | 'audio';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  hidden: boolean;
  items: TimelineItem[];
}

export type CaptionStyleId = 'bold-pop' | 'clean-box' | 'editorial-reveal' | 'karaoke-pill' | 'minimal';

export interface CaptionStyle {
  preset: CaptionStyleId;
  fontFamily: string;
  fontWeight: number;
  fontSize: number; // fraction of canvas width
  color: string;
  activeColor: string;
  background: string;
  uppercase: boolean;
  position: 'lower' | 'center' | 'upper';
  y: number; // normalized vertical anchor of caption block center
  maxWords: number;
  maxChars: number;
  highlightActiveWord: boolean;
  animation: 'none' | 'pop' | 'rise';
}

export interface CaptionOverride {text?: string; hidden?: boolean; emphasis?: boolean; breakAfter?: boolean}

export interface CaptionsData {
  enabled: boolean;
  style: CaptionStyle;
  /** Track whose video items drive caption timing (usually main video). */
  sourceTrackId: string;
  /** Keyed by word id `${assetId}:${index}`. */
  overrides: Record<string, CaptionOverride>;
  removeFillers: boolean;
}

export interface Marker {id: string; t: number; label: string; kind: 'beat' | 'section' | 'note' | 'hook'; color?: string}

export interface CutSettings {width: number; height: number; fps: number; aspect: Aspect; background: string}

export interface Cut {
  id: string;
  name: string;
  strategy: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  provenance: Provenance;
  settings: CutSettings;
  tracks: Track[];
  captions: CaptionsData;
  markers: Marker[];
  rationale: string[];
  look: LookId;
  recipeId?: string;
  /** Hook variant group for A/B testing. */
  variantOf?: string;
}

// ── Project ─────────────────────────────────────────────────────────────────

export interface Brief {
  title: string;
  audience: string;
  purpose: string;
  tone: string;
  platform: Platform;
  contentType: ContentType;
  targetDuration: number;
  references: string;
  constraints: string;
  ctaText: string;
  speakerName: string;
  speakerTitle: string;
  brandColor: string;
  brandFont: string;
}

export interface PostDraft {
  id: string;
  platform: Platform;
  cutId: string;
  title: string;
  description: string;
  caption: string;
  hashtags: string[];
  thumbnailTime: number;
  thumbnailUrl?: string;
  postingTimeSuggestion: string;
  postingTimeEvidence: string;
  privacy: 'private' | 'unlisted' | 'public';
  provenance: Provenance;
  updatedAt: string;
}

export interface ExportRecord {
  id: string;
  cutId: string;
  cutName: string;
  preset: string;
  createdAt: string;
  state: JobState;
  progress: number;
  file?: string;
  url?: string;
  error?: string;
  width?: number;
  height?: number;
  duration?: number;
  size?: number;
  lufs?: number | null;
  truePeak?: number | null;
}

export interface PublishRecord {
  id: string;
  platform: 'youtube' | 'instagram';
  exportId: string;
  postDraftId: string;
  createdAt: string;
  state: 'pending-confirmation' | 'uploading' | 'processing' | 'published' | 'failed' | 'cancelled';
  /** Only set when the platform confirmed. */
  remoteId?: string;
  permalink?: string;
  message?: string;
  log: {t: string; msg: string}[];
}

export interface VariantTest {
  id: string;
  name: string;
  createdAt: string;
  hypothesis: string;
  cutIds: string[];
  /** Linked remote posts & their metrics (measured) */
  results: Record<string, {remoteId?: string; platform?: string; metrics?: Record<string, number>; source?: string; fetchedAt?: string}>;
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  brief: Brief;
  assetIds: string[];
  referenceIds: string[];
  recipeId?: string;
  cuts: Cut[];
  activeCutId?: string;
  postDrafts: PostDraft[];
  exports: ExportRecord[];
  publishes: PublishRecord[];
  variantTests: VariantTest[];
}

// ── Render input (shared by preview Player and server renderer) ─────────────

export interface RenderAsset {id: string; url: string; width: number; height: number; duration: number; hasAudio: boolean; enhancedAudioUrl?: string; kind: AssetKind}

export interface TimelineWord {
  id: string;
  text: string;
  start: number;
  end: number;
  emphasis: boolean;
  breakAfter: boolean;
}

export interface RenderInput {
  cut: Cut;
  assets: Record<string, RenderAsset>;
  words: TimelineWord[];
  fontBaseUrl: string;
  showPlaceholders: boolean;
  /** Draw platform safe-zone guides (preview only). */
  safeZones?: Platform | null;
}
