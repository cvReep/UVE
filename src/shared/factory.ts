import {ASPECT_DIMENSIONS, captionStyle, NEUTRAL_COLOR, titleStyle} from './presets';
import type {
  Aspect, AudioItem, Cut, PlaceholderItem, Provenance, TextItem, TextTemplate, Track, TrackKind, VideoItem,
} from './types';
import {uid} from './timeline';

export function makeTrack(kind: TrackKind, name: string, id?: string): Track {
  return {id: id ?? uid('trk'), kind, name, muted: false, locked: false, hidden: false, items: []};
}

/** Standard track layout: V2 overlay, V1 main, T1/T2 text, A1 music, A2 sfx. */
export function emptyCut(name: string, aspect: Aspect, opts: {fps?: number; strategy?: string; provenance?: Provenance; accent?: string} = {}): Cut {
  const dims = ASPECT_DIMENSIONS[aspect];
  const v1 = makeTrack('video', 'V1 · Main', uid('v1'));
  const now = new Date().toISOString();
  return {
    id: uid('cut'),
    name,
    strategy: opts.strategy ?? 'manual',
    description: '',
    createdAt: now,
    updatedAt: now,
    provenance: opts.provenance ?? {source: 'human'},
    settings: {...dims, fps: opts.fps ?? 30, aspect, background: '#000000'},
    tracks: [
      makeTrack('text', 'T2 · Callouts'),
      makeTrack('text', 'T1 · Titles'),
      makeTrack('overlay', 'V2 · B-roll'),
      v1,
      makeTrack('audio', 'A1 · Music'),
      makeTrack('audio', 'A2 · SFX'),
    ],
    captions: {
      enabled: true,
      style: captionStyle(aspect === '16:9' ? 'minimal' : 'bold-pop', opts.accent, aspect),
      sourceTrackId: v1.id,
      overrides: {},
      removeFillers: true,
    },
    markers: [],
    rationale: [],
    look: 'clean',
  };
}

export const trackByName = (cut: Cut, prefix: string) => cut.tracks.find((t) => t.name.startsWith(prefix));

export function videoItem(p: Partial<VideoItem> & Pick<VideoItem, 'assetId' | 'start' | 'duration' | 'in'>): VideoItem {
  return {
    id: uid('vid'), type: 'video', speed: 1, fit: 'cover', framing: [{t: 0, value: {x: 0.5, y: 0.45, zoom: 1}, ease: 'ease'}],
    color: {...NEUTRAL_COLOR}, opacity: 1, volumeDb: 0, muted: false, enhanceVoice: true, fadeIn: 0.02, fadeOut: 0.02,
    provenance: {source: 'human'},
    ...p,
  };
}

export function textItem(template: TextTemplate, text: string, p: Partial<TextItem> & Pick<TextItem, 'start' | 'duration'>, aspect: Aspect = '9:16', accent?: string): TextItem {
  const defaults: Record<TextTemplate, Partial<TextItem>> = {
    title: {style: titleStyle('statement', accent, aspect), position: {x: 0.5, y: 0.3}, maxWidth: 0.84, animIn: 'rise', animOut: 'fade'},
    kicker: {style: titleStyle('outline', accent, aspect), position: {x: 0.5, y: 0.2}, maxWidth: 0.8, animIn: 'fade', animOut: 'fade'},
    'lower-third': {style: titleStyle('minimal', accent, aspect), position: {x: 0.08, y: aspect === '16:9' ? 0.8 : 0.6}, maxWidth: 0.7, animIn: 'wipe', animOut: 'fade'},
    callout: {style: titleStyle('boxed', accent, aspect), position: {x: 0.5, y: 0.22}, maxWidth: 0.8, animIn: 'pop', animOut: 'fade'},
    cta: {style: titleStyle('statement', accent, aspect), position: {x: 0.5, y: 0.42}, maxWidth: 0.82, animIn: 'rise', animOut: 'fade'},
    chapter: {style: titleStyle('editorial', accent, aspect), position: {x: 0.08, y: 0.18}, maxWidth: 0.84, animIn: 'wipe', animOut: 'fade'},
  };
  return {
    id: uid('txt'), type: 'text', template, text, animDuration: 0.35, provenance: {source: 'human'},
    ...(defaults[template] as Omit<TextItem, 'id' | 'type' | 'template' | 'text' | 'start' | 'duration' | 'provenance' | 'animDuration'>),
    ...p,
  } as TextItem;
}

export function audioItem(p: Partial<AudioItem> & Pick<AudioItem, 'assetId' | 'start' | 'duration' | 'role'>): AudioItem {
  return {
    id: uid('aud'), type: 'audio', in: 0, volumeDb: p.role === 'music' ? -20 : -12, fadeIn: p.role === 'music' ? 1 : 0, fadeOut: p.role === 'music' ? 1.5 : 0,
    duck: p.role === 'music', duckDb: -10, provenance: {source: 'human'},
    ...p,
  };
}

export function placeholderItem(p: Partial<PlaceholderItem> & Pick<PlaceholderItem, 'start' | 'duration' | 'description'>): PlaceholderItem {
  return {id: uid('ph'), type: 'placeholder', kind: 'b-roll', includeInRender: false, provenance: {source: 'placeholder'}, ...p};
}
