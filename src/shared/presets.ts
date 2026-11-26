import type {
  Aspect, Brief, CaptionStyle, CaptionStyleId, ColorAdjust, LookId, Platform, TextStyle, TitleStyleId,
} from './types';

export const ASPECT_DIMENSIONS: Record<Aspect, {width: number; height: number}> = {
  '9:16': {width: 1080, height: 1920},
  '1:1': {width: 1080, height: 1080},
  '4:5': {width: 1080, height: 1350},
  '16:9': {width: 1920, height: 1080},
};

export const PLATFORM_ASPECT: Record<Platform, Aspect> = {
  'instagram-reels': '9:16',
  'youtube-shorts': '9:16',
  youtube: '16:9',
};

export const FONT_STACK = {
  display: 'Inter Display',
  text: 'Inter',
  mono: 'JetBrains Mono',
} as const;

/** Font files bundled with the app (SIL Open Font License) so preview & render match on any machine. */
export const BUNDLED_FONTS: {family: string; weight: number; file: string}[] = [
  {family: 'Inter', weight: 400, file: 'Inter-Regular.otf'},
  {family: 'Inter', weight: 500, file: 'Inter-Medium.otf'},
  {family: 'Inter', weight: 600, file: 'Inter-SemiBold.otf'},
  {family: 'Inter', weight: 700, file: 'Inter-Bold.otf'},
  {family: 'Inter Display', weight: 300, file: 'InterDisplay-Light.otf'},
  {family: 'Inter Display', weight: 500, file: 'InterDisplay-Medium.otf'},
  {family: 'Inter Display', weight: 700, file: 'InterDisplay-Bold.otf'},
  {family: 'Inter Display', weight: 800, file: 'InterDisplay-ExtraBold.otf'},
  {family: 'Inter Display', weight: 900, file: 'InterDisplay-Black.otf'},
  {family: 'JetBrains Mono', weight: 500, file: 'JetBrainsMono-Medium.ttf'},
];

// ── Captions ────────────────────────────────────────────────────────────────

export const CAPTION_STYLES: Record<CaptionStyleId, CaptionStyle & {label: string; description: string}> = {
  'bold-pop': {
    label: 'Bold Pop', description: 'Short phrases, heavy display type, active word in your accent colour. Built for vertical.',
    preset: 'bold-pop', fontFamily: FONT_STACK.display, fontWeight: 800, fontSize: 0.066, color: '#FFFFFF',
    activeColor: '#FFD43B', background: 'transparent', uppercase: false, position: 'lower', y: 0.68,
    maxWords: 3, maxChars: 18, highlightActiveWord: true, animation: 'pop',
  },
  'clean-box': {
    label: 'Clean Box', description: 'Sentence-case lines on a soft dark plate. Calm, legible, works on any footage.',
    preset: 'clean-box', fontFamily: FONT_STACK.text, fontWeight: 600, fontSize: 0.042, color: '#FFFFFF',
    activeColor: '#FFFFFF', background: 'rgba(10,10,12,0.72)', uppercase: false, position: 'lower', y: 0.74,
    maxWords: 7, maxChars: 34, highlightActiveWord: false, animation: 'none',
  },
  'editorial-reveal': {
    label: 'Editorial Reveal', description: 'Light display type; words brighten as they are spoken. Premium, understated.',
    preset: 'editorial-reveal', fontFamily: FONT_STACK.display, fontWeight: 500, fontSize: 0.056, color: 'rgba(255,255,255,0.42)',
    activeColor: '#FFFFFF', background: 'transparent', uppercase: false, position: 'lower', y: 0.7,
    maxWords: 5, maxChars: 26, highlightActiveWord: true, animation: 'rise',
  },
  'karaoke-pill': {
    label: 'Pill Highlight', description: 'Active word sits on an accent pill. Energetic without being noisy.',
    preset: 'karaoke-pill', fontFamily: FONT_STACK.display, fontWeight: 800, fontSize: 0.058, color: '#FFFFFF',
    activeColor: '#0B0B0D', background: '#FFD43B', uppercase: true, position: 'center', y: 0.62,
    maxWords: 3, maxChars: 16, highlightActiveWord: true, animation: 'pop',
  },
  minimal: {
    label: 'Minimal', description: 'Small subtitle-style captions for landscape and educational edits.',
    preset: 'minimal', fontFamily: FONT_STACK.text, fontWeight: 500, fontSize: 0.026, color: '#FFFFFF',
    activeColor: '#FFFFFF', background: 'transparent', uppercase: false, position: 'lower', y: 0.88,
    maxWords: 10, maxChars: 48, highlightActiveWord: false, animation: 'none',
  },
};

export function captionStyle(id: CaptionStyleId, accent?: string, aspect?: Aspect): CaptionStyle {
  const {label: _l, description: _d, ...s} = CAPTION_STYLES[id];
  const style: CaptionStyle = {...s};
  if (accent && id === 'bold-pop') style.activeColor = accent;
  if (accent && id === 'karaoke-pill') style.background = accent;
  if (aspect === '16:9') {
    // Landscape canvases are wider: scale type down so line lengths stay readable.
    style.fontSize = +(style.fontSize * 0.62).toFixed(4);
    style.y = Math.min(0.86, style.y + 0.12);
  }
  return style;
}

// ── Titles ──────────────────────────────────────────────────────────────────

export const TITLE_STYLES: Record<TitleStyleId, TextStyle & {label: string}> = {
  statement: {
    label: 'Statement', preset: 'statement', fontFamily: FONT_STACK.display, fontWeight: 900, fontSize: 0.085,
    color: '#FFFFFF', accent: '#FFD43B', background: 'transparent', uppercase: false, letterSpacing: -0.025, align: 'center', shadow: true,
  },
  editorial: {
    label: 'Editorial', preset: 'editorial', fontFamily: FONT_STACK.display, fontWeight: 300, fontSize: 0.072,
    color: '#FFFFFF', accent: '#FFD43B', background: 'transparent', uppercase: false, letterSpacing: -0.03, align: 'left', shadow: true,
  },
  boxed: {
    label: 'Boxed', preset: 'boxed', fontFamily: FONT_STACK.display, fontWeight: 800, fontSize: 0.056,
    color: '#0B0B0D', accent: '#FFD43B', background: '#FFFFFF', uppercase: false, letterSpacing: -0.015, align: 'center', shadow: false,
  },
  outline: {
    label: 'Kicker', preset: 'outline', fontFamily: FONT_STACK.text, fontWeight: 700, fontSize: 0.03,
    color: '#FFFFFF', accent: '#FFD43B', background: 'transparent', uppercase: true, letterSpacing: 0.14, align: 'center', shadow: true,
  },
  minimal: {
    label: 'Minimal', preset: 'minimal', fontFamily: FONT_STACK.text, fontWeight: 600, fontSize: 0.038,
    color: '#FFFFFF', accent: '#FFD43B', background: 'transparent', uppercase: false, letterSpacing: -0.01, align: 'left', shadow: true,
  },
};

export function titleStyle(id: TitleStyleId, accent?: string, aspect?: Aspect): TextStyle {
  const {label: _l, ...s} = TITLE_STYLES[id];
  const style: TextStyle = {...s};
  if (accent) style.accent = accent;
  if (aspect === '16:9') style.fontSize = +(style.fontSize * 0.6).toFixed(4);
  return style;
}

// ── Color looks ─────────────────────────────────────────────────────────────

export const NEUTRAL_COLOR: ColorAdjust = {exposure: 0, contrast: 0, saturation: 0, temperature: 0, vignette: 0};

export const LOOKS: Record<LookId, {label: string; description: string; adjust: ColorAdjust}> = {
  none: {label: 'None', description: 'Untouched footage.', adjust: NEUTRAL_COLOR},
  clean: {label: 'Clean', description: 'Gentle contrast and saturation lift.', adjust: {exposure: 0.02, contrast: 0.08, saturation: 0.06, temperature: 0, vignette: 0.06}},
  'warm-film': {label: 'Warm Film', description: 'Soft warmth, slightly lifted, filmic vignette.', adjust: {exposure: 0.02, contrast: 0.05, saturation: -0.04, temperature: 0.22, vignette: 0.18}},
  'cool-tech': {label: 'Cool Tech', description: 'Crisp, cooler whites for product and tech.', adjust: {exposure: 0.03, contrast: 0.12, saturation: -0.02, temperature: -0.18, vignette: 0.08}},
  punchy: {label: 'Punchy', description: 'Higher contrast and colour for gaming and recaps.', adjust: {exposure: 0, contrast: 0.2, saturation: 0.18, temperature: 0.02, vignette: 0.1}},
  'muted-editorial': {label: 'Muted Editorial', description: 'Desaturated, soft contrast, magazine feel.', adjust: {exposure: 0.02, contrast: -0.04, saturation: -0.22, temperature: 0.06, vignette: 0.12}},
  noir: {label: 'Noir', description: 'Black and white with deep contrast.', adjust: {exposure: 0, contrast: 0.25, saturation: -1, temperature: 0, vignette: 0.25}},
};

export function combineColor(a: ColorAdjust, b: ColorAdjust): ColorAdjust {
  const c = (v: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, v));
  return {
    exposure: c(a.exposure + b.exposure),
    contrast: c(a.contrast + b.contrast),
    saturation: c(a.saturation + b.saturation),
    temperature: c(a.temperature + b.temperature),
    vignette: c(a.vignette + b.vignette, 0, 1),
  };
}

// ── Export presets ──────────────────────────────────────────────────────────

export interface ExportPreset {
  id: string;
  label: string;
  platform?: Platform;
  aspect: Aspect;
  width: number;
  height: number;
  fps: number;
  codec: 'h264' | 'h265' | 'vp9' | 'prores';
  crf: number;
  audioBitrate: string;
  loudnessTarget: number; // LUFS integrated
  truePeak: number; // dBTP
  maxDuration?: number;
  minDuration?: number;
  maxFileSizeMB?: number;
  notes: string[];
}

export const EXPORT_PRESETS: Record<string, ExportPreset> = {
  'instagram-reels': {
    id: 'instagram-reels', label: 'Instagram Reels', platform: 'instagram-reels', aspect: '9:16', width: 1080, height: 1920,
    fps: 30, codec: 'h264', crf: 17, audioBitrate: '256k', loudnessTarget: -14, truePeak: -1,
    minDuration: 3, maxDuration: 900, maxFileSizeMB: 300,
    notes: ['H.264 High, AAC 48 kHz, 1080×1920', 'Instagram Graph API accepts Reels from 3 s to 15 min and up to 300 MB'],
  },
  'youtube-shorts': {
    id: 'youtube-shorts', label: 'YouTube Shorts', platform: 'youtube-shorts', aspect: '9:16', width: 1080, height: 1920,
    fps: 30, codec: 'h264', crf: 17, audioBitrate: '256k', loudnessTarget: -14, truePeak: -1, maxDuration: 180,
    notes: ['Vertical or square, up to 3 minutes is classified as a Short', 'YouTube normalizes playback to about −14 LUFS'],
  },
  youtube: {
    id: 'youtube', label: 'YouTube (16:9)', platform: 'youtube', aspect: '16:9', width: 1920, height: 1080,
    fps: 30, codec: 'h264', crf: 16, audioBitrate: '320k', loudnessTarget: -14, truePeak: -1,
    notes: ['1080p H.264 High with high-bitrate AAC — YouTube re-encodes everything, so feed it quality'],
  },
  'square-feed': {
    id: 'square-feed', label: 'Square Feed (1:1)', aspect: '1:1', width: 1080, height: 1080,
    fps: 30, codec: 'h264', crf: 17, audioBitrate: '256k', loudnessTarget: -14, truePeak: -1, notes: ['Feed posts and ads'],
  },
  'master-prores': {
    id: 'master-prores', label: 'Master (ProRes, current canvas)', aspect: '16:9', width: 0, height: 0,
    fps: 0, codec: 'prores', crf: 0, audioBitrate: '320k', loudnessTarget: -16, truePeak: -1, notes: ['Large intermediate for finishing in another NLE. Width/height/fps follow the cut.'],
  },
};

// ── Platform safe zones (approximate areas covered by app UI) ───────────────

export interface SafeZone {top: number; bottom: number; left: number; right: number; label: string; note: string}

export const SAFE_ZONES: Record<Platform, SafeZone> = {
  'instagram-reels': {top: 0.11, bottom: 0.22, left: 0.06, right: 0.15, label: 'Instagram Reels', note: 'Approximate: header at top; caption, audio label and action buttons along the bottom and right.'},
  'youtube-shorts': {top: 0.1, bottom: 0.2, left: 0.06, right: 0.16, label: 'YouTube Shorts', note: 'Approximate: search/menu at top; title, channel and action rail at bottom and right.'},
  youtube: {top: 0.05, bottom: 0.1, left: 0.05, right: 0.05, label: 'YouTube (title safe)', note: 'Classic 90% title-safe area; the progress bar and controls cover the bottom on hover.'},
};

export const DEFAULT_BRIEF: Brief = {
  title: '',
  audience: '',
  purpose: '',
  tone: 'Confident, warm, direct',
  platform: 'instagram-reels',
  contentType: 'talking-head',
  targetDuration: 30,
  references: '',
  constraints: 'No gratuitous effects. Captions must stay readable on a phone.',
  ctaText: 'Follow for part two',
  speakerName: '',
  speakerTitle: '',
  brandColor: '#FFD43B',
  brandFont: FONT_STACK.display,
};

export const FILLER_WORDS = new Set(['um', 'uh', 'erm', 'uhm', 'hmm', 'mm', 'ah']);
