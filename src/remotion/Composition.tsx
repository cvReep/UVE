// THE composition. Rendered by @remotion/player for live preview in the editor
// and by @remotion/renderer for export — one code path, identical output.
import React, {useEffect, useMemo, useState} from 'react';
import {
  AbsoluteFill, Audio, Img, OffthreadVideo, Sequence, continueRender, delayRender, interpolate, spring, useCurrentFrame, useVideoConfig, Easing,
} from 'remotion';
import type {
  AudioItem, CaptionStyle, ColorAdjust, ImageItem, PlaceholderItem, RenderAsset, RenderInput, TextItem, TimelineItem, VideoItem,
} from '../shared/types';
import {BUNDLED_FONTS, combineColor, LOOKS, SAFE_ZONES} from '../shared/presets';
import {interpolateFraming, itemEnd} from '../shared/timeline';
import {activeGroupAt, groupWords} from '../shared/captions';
import {dbToGain, duckDbAt, fadeGain, speechIntervals} from '../shared/audio';

const f = (t: number, fps: number) => Math.round(t * fps);

// ── Fonts ──────────────────────────────────────────────────────────────────
const loadedBases = new Set<string>();
export function useFonts(base: string) {
  const [handle] = useState(() => (loadedBases.has(base) ? null : delayRender('fonts', {timeoutInMilliseconds: 20000})));
  useEffect(() => {
    if (loadedBases.has(base) || typeof document === 'undefined') { if (handle !== null) continueRender(handle); return; }
    const faces = BUNDLED_FONTS.map((ff) => new FontFace(ff.family, `url(${base}/${ff.file})`, {weight: String(ff.weight)}));
    Promise.all(faces.map((face) => face.load().then((l) => document.fonts.add(l)).catch(() => null)))
      .finally(() => { loadedBases.add(base); if (handle !== null) continueRender(handle); });
  }, [base, handle]);
}

// ── Root ───────────────────────────────────────────────────────────────────
export const CutComposition: React.FC<RenderInput> = (input) => {
  const {cut, assets, words, showPlaceholders} = input;
  useFonts(input.fontBaseUrl);
  const {fps} = useVideoConfig();
  const visualTracks = useMemo(() => [...cut.tracks].filter((t) => (t.kind === 'video' || t.kind === 'overlay') && !t.hidden).reverse(), [cut.tracks]);
  const textTracks = useMemo(() => [...cut.tracks].filter((t) => t.kind === 'text' && !t.hidden).reverse(), [cut.tracks]);
  const audioTracks = useMemo(() => cut.tracks.filter((t) => t.kind === 'audio'), [cut.tracks]);
  const intervals = useMemo(() => speechIntervals(words), [words]);
  const look = LOOKS[cut.look]?.adjust;

  return (
    <AbsoluteFill style={{backgroundColor: cut.settings.background, overflow: 'hidden'}}>
      {visualTracks.map((track) => (
        <AbsoluteFill key={track.id}>
          {track.items.map((it, idx) => {
            const next = track.items[idx + 1];
            if (it.type === 'video') return <VideoSeq key={it.id} item={it} next={next} asset={assets[it.assetId]} look={look} muted={track.muted} fps={fps} />;
            if (it.type === 'image') return <Sequence key={it.id} from={f(it.start, fps)} durationInFrames={Math.max(1, f(it.duration, fps))} premountFor={fps}><ImageClip item={it} asset={assets[it.assetId]} look={look} /></Sequence>;
            if (it.type === 'placeholder' && (showPlaceholders || it.includeInRender)) return <Sequence key={it.id} from={f(it.start, fps)} durationInFrames={Math.max(1, f(it.duration, fps))}><PlaceholderCard item={it} ghost={!it.includeInRender} /></Sequence>;
            return null;
          })}
          {track.items.map((it) => (it.type === 'video' && it.transitionIn && (it.transitionIn.kind === 'dip-to-black' || it.transitionIn.kind === 'dip-to-white') ? (
            <Sequence key={`dip-${it.id}`} from={Math.max(0, f(it.start - it.transitionIn.duration / 2, fps))} durationInFrames={Math.max(2, f(it.transitionIn.duration, fps))}>
              <Dip color={it.transitionIn.kind === 'dip-to-black' ? '#000' : '#fff'} />
            </Sequence>
          ) : null))}
        </AbsoluteFill>
      ))}
      {look && look.vignette > 0 ? <Vignette amount={look.vignette} /> : null}
      {cut.captions.enabled ? <Captions words={words} style={cut.captions.style} /> : null}
      {textTracks.map((track) => (
        <AbsoluteFill key={track.id}>
          {track.items.map((it) => (it.type === 'text' ? (
            <Sequence key={it.id} from={f(it.start, fps)} durationInFrames={Math.max(1, f(it.duration, fps))}><TextLayer item={it} /></Sequence>
          ) : null))}
        </AbsoluteFill>
      ))}
      {audioTracks.map((track) => track.items.map((it) => (it.type === 'audio' && assets[it.assetId] && !track.muted ? (
        <Sequence key={it.id} from={f(it.start, fps)} durationInFrames={Math.max(1, f(it.duration, fps))} premountFor={fps}>
          <AudioClip item={it} asset={assets[it.assetId]} intervals={intervals} />
        </Sequence>
      ) : null)))}
      {input.safeZones ? <SafeZoneGuides platform={input.safeZones} /> : null}
    </AbsoluteFill>
  );
};

// ── Video ──────────────────────────────────────────────────────────────────
const VideoSeq: React.FC<{item: VideoItem; next?: TimelineItem; asset?: RenderAsset; look?: ColorAdjust; muted: boolean; fps: number}> = ({item, next, asset, look, muted, fps}) => {
  if (!asset) return <Sequence from={f(item.start, fps)} durationInFrames={Math.max(1, f(item.duration, fps))}><Missing /></Sequence>;
  // Crossfade/push into the next clip: extend this clip underneath it (if media allows).
  const nt = next?.type === 'video' && next.transitionIn && (next.transitionIn.kind === 'crossfade' || next.transitionIn.kind === 'push') && Math.abs(next.start - itemEnd(item)) < 0.05 ? next.transitionIn.duration : 0;
  const available = (asset.duration - item.in) / item.speed - item.duration;
  const tail = Math.max(0, Math.min(nt, available));
  return (
    <Sequence from={f(item.start, fps)} durationInFrames={Math.max(1, f(item.duration + tail, fps))} premountFor={Math.round(fps * 1.2)}>
      <VideoClip item={item} asset={asset} look={look} muted={muted} tailSec={tail} />
    </Sequence>
  );
};

function colorStyle(c: ColorAdjust): React.CSSProperties {
  const parts = [`brightness(${(1 + c.exposure * 0.55).toFixed(3)})`, `contrast(${(1 + c.contrast * 0.7).toFixed(3)})`, `saturate(${Math.max(0, 1 + c.saturation).toFixed(3)})`];
  return {filter: parts.join(' ')};
}

export function layoutFor(srcW: number, srcH: number, W: number, H: number, fit: 'cover' | 'contain', focus: {x: number; y: number; zoom: number}) {
  const base = fit === 'cover' ? Math.max(W / srcW, H / srcH) : Math.min(W / srcW, H / srcH);
  const s = base * Math.max(0.1, focus.zoom);
  const w = srcW * s;
  const h = srcH * s;
  let left = W / 2 - focus.x * w;
  let top = H / 2 - focus.y * h;
  if (w >= W) left = Math.min(0, Math.max(W - w, left)); else left = (W - w) / 2;
  if (h >= H) top = Math.min(0, Math.max(H - h, top)); else top = (H - h) / 2;
  return {left, top, width: w, height: h};
}

const VideoClip: React.FC<{item: VideoItem; asset: RenderAsset; look?: ColorAdjust; muted: boolean; tailSec: number}> = ({item, asset, look, muted, tailSec}) => {
  const frame = useCurrentFrame();
  const {fps, width: W, height: H} = useVideoConfig();
  const t = frame / fps;
  const focus = interpolateFraming(item.framing, Math.min(t, item.duration));
  const color = look ? combineColor(look, item.color) : item.color;
  const useEnhanced = item.enhanceVoice && !!asset.enhancedAudioUrl && asset.hasAudio;
  const gain = (fr: number) => {
    if (muted || item.muted) return 0;
    const lt = fr / fps;
    const tailFade = lt > item.duration ? Math.max(0, 1 - (lt - item.duration) / Math.max(0.01, tailSec)) : 1;
    return dbToGain(item.volumeDb) * fadeGain(Math.min(lt, item.duration), item.duration, item.fadeIn, item.fadeOut) * tailFade;
  };
  let opacity = item.opacity;
  let translateX = 0;
  if (item.transitionIn && item.transitionIn.kind === 'crossfade') opacity *= interpolate(t, [0, item.transitionIn.duration], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  if (item.transitionIn && item.transitionIn.kind === 'push') translateX = interpolate(t, [0, item.transitionIn.duration], [W, 0], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.bezier(0.2, 0.8, 0.2, 1)});
  const trimBefore = Math.round(item.in * fps);
  const media = (fit: 'cover' | 'contain', extra: React.CSSProperties = {}, withAudio = true) => {
    const l = layoutFor(asset.width || W, asset.height || H, W, H, fit, fit === 'cover' ? focus : {...focus, x: 0.5, y: 0.5});
    return (
      <OffthreadVideo
        src={asset.url}
        trimBefore={trimBefore}
        playbackRate={item.speed}
        muted={!withAudio || useEnhanced || muted || item.muted}
        volume={withAudio ? gain : 0}
        pauseWhenBuffering
        style={{position: 'absolute', left: l.left, top: l.top, width: l.width, height: l.height, maxWidth: 'none', ...colorStyle(color), ...extra}}
      />
    );
  };
  return (
    <AbsoluteFill style={{opacity, transform: translateX ? `translateX(${translateX}px)` : undefined}}>
      {item.fit === 'contain-blur' ? (
        <>
          {media('cover', {filter: 'blur(40px) brightness(0.55) saturate(1.2)', transform: 'scale(1.15)'}, false)}
          {media('contain')}
        </>
      ) : media(item.fit === 'contain' ? 'contain' : 'cover')}
      {Math.abs(color.temperature) > 0.01 ? (
        <AbsoluteFill style={{backgroundColor: color.temperature > 0 ? '#ff9b42' : '#3d8bff', mixBlendMode: 'soft-light', opacity: Math.min(0.6, Math.abs(color.temperature) * 0.65)}} />
      ) : null}
      {useEnhanced ? <Audio src={asset.enhancedAudioUrl!} trimBefore={trimBefore} playbackRate={item.speed} volume={gain} pauseWhenBuffering /> : null}
    </AbsoluteFill>
  );
};

const ImageClip: React.FC<{item: ImageItem; asset?: RenderAsset; look?: ColorAdjust}> = ({item, asset, look}) => {
  const frame = useCurrentFrame();
  const {fps, width: W, height: H} = useVideoConfig();
  if (!asset) return <Missing />;
  const focus = interpolateFraming(item.framing, frame / fps);
  const l = layoutFor(asset.width || W, asset.height || H, W, H, item.fit, focus);
  const color = look ?? {exposure: 0, contrast: 0, saturation: 0, temperature: 0, vignette: 0};
  return <Img src={asset.url} style={{position: 'absolute', left: l.left, top: l.top, width: l.width, height: l.height, opacity: item.opacity, ...colorStyle(color)}} />;
};

const Dip: React.FC<{color: string}> = ({color}) => {
  const frame = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  const mid = durationInFrames / 2;
  const o = frame < mid ? frame / mid : 1 - (frame - mid) / mid;
  return <AbsoluteFill style={{backgroundColor: color, opacity: Math.max(0, Math.min(1, o))}} />;
};

const Vignette: React.FC<{amount: number}> = ({amount}) => (
  <AbsoluteFill style={{background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 55%, rgba(0,0,0,${(amount * 0.75).toFixed(3)}) 100%)`, pointerEvents: 'none'}} />
);

const Missing: React.FC = () => (
  <AbsoluteFill style={{background: 'repeating-linear-gradient(45deg,#1a1a1d,#1a1a1d 24px,#222226 24px,#222226 48px)', alignItems: 'center', justifyContent: 'center', color: '#ff6b6b', fontFamily: 'Inter', fontSize: 40}}>Missing media</AbsoluteFill>
);

const PlaceholderCard: React.FC<{item: PlaceholderItem; ghost: boolean}> = ({item, ghost}) => {
  const {width: W} = useVideoConfig();
  const u = W / 1080;
  return (
    <AbsoluteFill style={{alignItems: 'center', justifyContent: 'center', pointerEvents: 'none'}}>
      <div style={{
        width: '78%', padding: 36 * u, borderRadius: 28 * u, border: `${3 * u}px dashed rgba(255,212,59,0.85)`,
        background: ghost ? 'rgba(10,10,12,0.55)' : 'rgba(10,10,12,0.92)', color: '#fff', fontFamily: 'Inter', textAlign: 'center',
      }}>
        <div style={{fontSize: 26 * u, letterSpacing: '0.18em', fontWeight: 700, color: '#FFD43B'}}>{item.kind.toUpperCase()} PLACEHOLDER</div>
        <div style={{fontSize: 34 * u, marginTop: 14 * u, lineHeight: 1.3, fontWeight: 500}}>{item.description}</div>
        {ghost ? <div style={{fontSize: 22 * u, marginTop: 14 * u, opacity: 0.6}}>Preview only — not included in exports</div> : null}
      </div>
    </AbsoluteFill>
  );
};

// ── Audio ──────────────────────────────────────────────────────────────────
const AudioClip: React.FC<{item: AudioItem; asset: RenderAsset; intervals: {start: number; end: number}[]}> = ({item, asset, intervals}) => {
  const {fps} = useVideoConfig();
  return (
    <Audio
      src={asset.url}
      trimBefore={Math.round(item.in * fps)}
      pauseWhenBuffering
      volume={(fr) => {
        const lt = fr / fps;
        const duck = item.duck ? duckDbAt(item.start + lt, intervals, item.duckDb) : 0;
        return dbToGain(item.volumeDb + duck) * fadeGain(lt, item.duration, item.fadeIn, item.fadeOut);
      }}
    />
  );
};

// ── Captions ───────────────────────────────────────────────────────────────
const Captions: React.FC<{words: RenderInput['words']; style: CaptionStyle}> = ({words, style}) => {
  const frame = useCurrentFrame();
  const {fps, width: W, height: H} = useVideoConfig();
  const groups = useMemo(() => groupWords(words, style), [words, style]);
  const t = frame / fps;
  const g = activeGroupAt(groups, t);
  if (!g) return null;
  const size = style.fontSize * W;
  const local = t - g.start;
  const enter = style.animation === 'pop'
    ? spring({frame: Math.round(local * fps), fps, config: {damping: 18, stiffness: 260, mass: 0.6}, durationInFrames: 8})
    : style.animation === 'rise' ? Easing.out(Easing.cubic)(Math.min(1, local / 0.22)) : 1;
  const scale = style.animation === 'pop' ? 0.9 + 0.1 * enter : 1;
  const rise = style.animation === 'rise' ? (1 - enter) * size * 0.35 : 0;
  const boxed = style.preset === 'clean-box';
  const shadow = boxed ? 'none' : '0 2px 3px rgba(0,0,0,0.45), 0 6px 24px rgba(0,0,0,0.45)';
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <div style={{
        position: 'absolute', left: '8%', width: '84%', top: style.y * H, transform: `translateY(-50%) translateY(${rise}px) scale(${scale})`,
        opacity: style.animation === 'none' ? 1 : Math.min(1, enter * 1.4), display: 'flex', justifyContent: 'center',
      }}>
        <div style={{
          fontFamily: style.fontFamily, fontWeight: style.fontWeight, fontSize: size, lineHeight: 1.18, color: style.color, textAlign: 'center',
          textTransform: style.uppercase ? 'uppercase' : 'none', letterSpacing: style.uppercase ? '0.01em' : '-0.01em', textShadow: shadow,
          background: boxed ? style.background : 'transparent', borderRadius: boxed ? size * 0.32 : 0, padding: boxed ? `${size * 0.28}px ${size * 0.5}px` : 0,
          display: 'inline-block', maxWidth: '100%', wordBreak: 'normal', overflowWrap: 'break-word',
        }}>
          {g.words.map((w, i) => {
            const active = t >= w.start && t < (g.words[i + 1]?.start ?? g.end);
            const spoken = t >= w.start;
            let color = style.color;
            let bg = 'transparent';
            let wScale = 1;
            if (style.highlightActiveWord) {
              if (style.preset === 'editorial-reveal') color = spoken ? style.activeColor : style.color;
              else if (style.preset === 'karaoke-pill') { if (active) { color = style.activeColor; bg = style.background; } }
              else if (active) { color = style.activeColor; wScale = 1.06; }
            }
            if (w.emphasis && style.preset !== 'karaoke-pill') color = style.preset === 'bold-pop' ? style.activeColor : color;
            return (
              <span key={w.id} style={{
                color, background: bg, borderRadius: size * 0.22, padding: bg !== 'transparent' ? `0 ${size * 0.16}px` : 0, marginLeft: bg !== 'transparent' ? -size * 0.04 : 0,
                display: 'inline-block', transform: `scale(${wScale})`, transition: 'none', textShadow: bg !== 'transparent' ? 'none' : undefined,
              marginRight: i < g.words.length - 1 ? '0.26em' : 0,
              }}>{w.text}</span>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};

// ── Text / titles ─────────────────────────────────────────────────────────
const TextLayer: React.FC<{item: TextItem}> = ({item}) => {
  const frame = useCurrentFrame();
  const {fps, width: W, height: H} = useVideoConfig();
  const t = frame / fps;
  const s = item.style;
  const size = s.fontSize * W;
  const d = Math.max(0.12, item.animDuration);
  const pin = Easing.out(Easing.cubic)(Math.min(1, t / d));
  const outD = 0.25;
  const pout = item.animOut === 'none' ? 1 : Math.min(1, Math.max(0, (item.duration - t) / outD));
  let opacity = pout;
  let transform = '';
  let clip: string | undefined;
  switch (item.animIn) {
    case 'fade': opacity *= pin; break;
    case 'rise': opacity *= pin; transform += ` translateY(${(1 - pin) * size * 0.5}px)`; break;
    case 'pop': {
      const sp = spring({frame, fps, config: {damping: 14, stiffness: 220, mass: 0.7}});
      opacity *= Math.min(1, sp * 1.5); transform += ` scale(${0.86 + 0.14 * sp})`; break;
    }
    case 'wipe': clip = `inset(0 ${(1 - pin) * 100}% 0 0)`; break;
    default: break;
  }
  const text = item.animIn === 'type' ? item.text.slice(0, Math.ceil(item.text.length * Math.min(1, t / Math.max(d, item.text.length * 0.035)))) : item.text;
  const anchorX = item.style.align === 'center' ? '-50%' : item.style.align === 'right' ? '-100%' : '0';
  const base: React.CSSProperties = {
    position: 'absolute', left: item.position.x * W, top: item.position.y * H, width: item.maxWidth * W,
    transform: `translate(${anchorX}, -50%)${transform}`, opacity, clipPath: clip, textAlign: s.align,
    fontFamily: s.fontFamily, fontWeight: s.fontWeight, fontSize: size, color: s.color, letterSpacing: `${s.letterSpacing}em`,
    textTransform: s.uppercase ? 'uppercase' : 'none', lineHeight: 1.08, textShadow: s.shadow ? '0 2px 4px rgba(0,0,0,0.35), 0 10px 40px rgba(0,0,0,0.45)' : 'none',
    pointerEvents: 'none', textWrap: 'balance' as React.CSSProperties['textWrap'],
  };
  if (item.template === 'lower-third') {
    return (
      <div style={{...base, display: 'flex', gap: size * 0.45, alignItems: 'stretch', textAlign: 'left'}}>
        <div style={{width: Math.max(4, size * 0.12), background: s.accent, borderRadius: 4, transform: `scaleY(${pin})`, transformOrigin: 'top'}} />
        <div>
          <div style={{fontWeight: 700}}>{text}</div>
          {item.subtext ? <div style={{fontSize: size * 0.62, fontWeight: 500, opacity: 0.82, marginTop: size * 0.12, letterSpacing: '0.01em'}}>{item.subtext}</div> : null}
        </div>
      </div>
    );
  }
  if (item.template === 'chapter') {
    const [num, ...rest] = text.split('·');
    return (
      <div style={{...base, textAlign: 'left'}}>
        {rest.length ? <div style={{fontFamily: 'JetBrains Mono', fontWeight: 500, fontSize: size * 0.42, color: s.accent, letterSpacing: '0.12em', marginBottom: size * 0.18}}>{num.trim()}</div> : null}
        <div>{rest.length ? rest.join('·').trim() : text}</div>
      </div>
    );
  }
  if (s.background !== 'transparent' || item.template === 'callout' || item.template === 'cta') {
    const bg = s.background !== 'transparent' ? s.background : '#FFFFFF';
    return (
      <div style={{...base, display: 'flex', justifyContent: s.align === 'left' ? 'flex-start' : 'center', textShadow: 'none'}}>
        <span style={{background: bg, color: s.color, padding: `${size * 0.32}px ${size * 0.62}px`, borderRadius: size * 0.5, boxShadow: '0 18px 50px rgba(0,0,0,0.35)', display: 'inline-block'}}>
          {item.template === 'cta' ? <span style={{display: 'inline-block', width: size * 0.32, height: size * 0.32, borderRadius: '50%', background: s.accent, marginRight: size * 0.34, verticalAlign: 'middle', transform: 'translateY(-8%)'}} /> : null}
          {text}
        </span>
      </div>
    );
  }
  return (
    <div style={base}>
      {highlightAccent(text, s.accent)}
      {item.subtext ? <div style={{fontSize: size * 0.4, fontWeight: 500, opacity: 0.85, marginTop: size * 0.2, letterSpacing: '0.02em'}}>{item.subtext}</div> : null}
    </div>
  );
};

/** Words wrapped in *asterisks* render in the accent colour. */
function highlightAccent(text: string, accent: string): React.ReactNode {
  if (!text.includes('*')) return text;
  return text.split(/(\*[^*]+\*)/g).map((part, i) => (part.startsWith('*') && part.endsWith('*') ? <span key={i} style={{color: accent}}>{part.slice(1, -1)}</span> : <React.Fragment key={i}>{part}</React.Fragment>));
}

// ── Safe-zone guides (preview only) ───────────────────────────────────────
const SafeZoneGuides: React.FC<{platform: keyof typeof SAFE_ZONES}> = ({platform}) => {
  const z = SAFE_ZONES[platform];
  const shade = 'rgba(255, 70, 70, 0.16)';
  const line = '1px dashed rgba(255,120,120,0.8)';
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <div style={{position: 'absolute', left: 0, right: 0, top: 0, height: `${z.top * 100}%`, background: shade, borderBottom: line}} />
      <div style={{position: 'absolute', left: 0, right: 0, bottom: 0, height: `${z.bottom * 100}%`, background: shade, borderTop: line}} />
      <div style={{position: 'absolute', top: `${z.top * 100}%`, bottom: `${z.bottom * 100}%`, right: 0, width: `${z.right * 100}%`, background: shade, borderLeft: line}} />
      <div style={{position: 'absolute', top: `${z.top * 100}%`, bottom: `${z.bottom * 100}%`, left: 0, width: `${z.left * 100}%`, background: shade, borderRight: line}} />
    </AbsoluteFill>
  );
};
