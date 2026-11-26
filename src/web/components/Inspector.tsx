import React, {useMemo, useState} from 'react';
import {Diamond, Plus, Trash2, Star, CornerDownLeft, EyeOff, RectangleVertical, Square, RectangleHorizontal} from 'lucide-react';
import {useEditor} from '../store/editor';
import {post} from '../lib/api';
import {cx, tc} from '../lib/util';
import {CommitInput, Field, Prov, Seg, Slider, toast, toastError} from './ui';
import type {AudioItem, CaptionStyle, CaptionStyleId, Cut, Framing, LookId, PlaceholderItem, TextItem, TimelineItem, VideoItem, Aspect} from '../../shared/types';
import {CAPTION_STYLES, LOOKS, TITLE_STYLES, captionStyle, titleStyle} from '../../shared/presets';
import {findItem, interpolateFraming, removeFramingKeyframe, updateItem, upsertFramingKeyframe} from '../../shared/timeline';
import {deriveWords, groupWords, isFiller} from '../../shared/captions';
import {videoItem} from '../../shared/factory';

export function Inspector() {
  const [tab, setTab] = useState<'props' | 'captions'>('props');
  return (
    <>
      <div className="subtabs"><button className={tab === 'props' ? 'on' : ''} onClick={() => setTab('props')}>Properties</button><button className={tab === 'captions' ? 'on' : ''} onClick={() => setTab('captions')}>Captions</button></div>
      {tab === 'props' ? <Properties /> : <CaptionsPanel />}
    </>
  );
}

function Properties() {
  const cut = useEditor((s) => s.cut());
  const selection = useEditor((s) => s.selection);
  if (!cut) return null;
  const found = selection.length === 1 ? findItem(cut, selection[0]) : null;
  if (!found) return <CutSettings cut={cut} multi={selection.length} />;
  const it = found.item;
  return (
    <div className="inspector">
      <div className="isec">
        <div className="row between"><h4>{it.type === 'video' ? 'Video clip' : it.type === 'text' ? `Text · ${it.template}` : it.type === 'audio' ? `Audio · ${it.role}` : it.type === 'placeholder' ? 'Placeholder' : 'Image'}</h4><Prov p={it.provenance} /></div>
        {it.provenance.detail ? <p className="muted" style={{fontSize: 11.5}}>{it.provenance.detail}</p> : null}
        <div className="grid2">
          <NumField label="Start" value={it.start} onCommit={(v) => apply(it.id, {start: Math.max(0, v)})} />
          <NumField label="Duration" value={it.duration} onCommit={(v) => apply(it.id, {duration: Math.max(0.05, v)})} />
        </div>
      </div>
      {it.type === 'video' ? <VideoProps it={it} /> : it.type === 'text' ? <TextProps it={it} /> : it.type === 'audio' ? <AudioProps it={it} /> : it.type === 'placeholder' ? <PlaceholderProps it={it} /> : null}
    </div>
  );
}

const apply = (id: string, patch: Partial<TimelineItem> | ((d: any) => void)) => useEditor.getState().apply((c) => updateItem(c, id, patch as never));
/** Live (gesture) update for sliders; commit pushes one undo step. */
function useLive(id: string) {
  const s = useEditor.getState;
  return {
    change: (fn: (d: any) => void) => { if (!s().gestureBase) s().beginGesture(); s().live((b) => updateItem(b, id, fn as never)); },
    commit: () => s().endGesture(),
  };
}

function NumField({label, value, onCommit, step = 0.01}: {label: string; value: number; onCommit: (v: number) => void; step?: number}) {
  return <Field label={label}><CommitInput className="sm mono" value={value.toFixed(2)} onCommit={(v) => { const n = Number(v); if (Number.isFinite(n)) onCommit(n); }} /></Field>;
}

function VideoProps({it}: {it: VideoItem}) {
  const live = useLive(it.id);
  const playhead = useEditor((s) => s.playhead);
  const asset = useEditor((s) => s.assets[it.assetId]);
  const local = Math.max(0, Math.min(it.duration, playhead - it.start));
  const f = interpolateFraming(it.framing, local);
  const atKf = it.framing.find((k) => Math.abs(k.t - local) < 1 / 30);
  const setFraming = (patch: Partial<Framing>) => {
    const v = {...f, ...patch};
    if (!useEditor.getState().gestureBase) useEditor.getState().beginGesture();
    useEditor.getState().live((b) => {
      const cur = findItem(b, it.id)!.item as VideoItem;
      // single keyframe → move it; otherwise key at playhead
      if (cur.framing.length <= 1) return updateItem<VideoItem>(b, it.id, (d) => { d.framing = [{t: 0, value: v, ease: 'ease'}]; });
      return upsertFramingKeyframe(b, it.id, local, v);
    });
  };
  return (
    <>
      <div className="isec">
        <h4>Source</h4>
        <div className="row between"><span className="ellipsis dim">{asset?.name}</span><span className="mono muted">in {tc(it.in)}</span></div>
        <div className="grid2">
          <NumField label="Source in (s)" value={it.in} onCommit={(v) => apply(it.id, {in: Math.max(0, v)})} />
          <Field label="Speed"><select className="select sm" value={it.speed} onChange={(e) => apply(it.id, {speed: Number(e.target.value)})}>{[0.5, 0.75, 1, 1.25, 1.5, 2].map((x) => <option key={x} value={x}>{x}×</option>)}</select></Field>
        </div>
      </div>
      <div className="isec">
        <div className="row between"><h4>Framing & reframe</h4><span className="mono muted">{it.framing.length} key{it.framing.length === 1 ? '' : 's'}</span></div>
        <Seg small value={it.fit} onChange={(v) => apply(it.id, {fit: v})} options={[{value: 'cover', label: 'Fill (reframe)'}, {value: 'contain-blur', label: 'Fit + blur'}, {value: 'contain', label: 'Fit'}]} />
        <Slider label="Focus X" value={f.x} min={0} max={1} onChange={(v) => setFraming({x: v})} onCommit={live.commit} />
        <Slider label="Focus Y" value={f.y} min={0} max={1} onChange={(v) => setFraming({y: v})} onCommit={live.commit} />
        <Slider label="Zoom" value={f.zoom} min={1} max={2.5} onChange={(v) => setFraming({zoom: v})} onCommit={live.commit} fmt={(v) => `${v.toFixed(2)}×`} />
        <div className="row">
          <button className="btn sm" onClick={() => useEditor.getState().apply((c) => upsertFramingKeyframe(c, it.id, local, f))}><Diamond size={12} /> {atKf ? 'Update key' : 'Key at playhead'}</button>
          {atKf && it.framing.length > 1 ? <button className="btn sm ghost danger" onClick={() => useEditor.getState().apply((c) => removeFramingKeyframe(c, it.id, atKf.t))}><Trash2 size={12} /></button> : null}
        </div>
        <div className="kfs">{it.framing.map((k) => <span key={k.t} className={cx('kf', atKf === k && 'on')} onClick={() => useEditor.getState().seek(it.start + k.t)}>{k.t.toFixed(2)}s · {k.value.zoom.toFixed(2)}×</span>)}</div>
      </div>
      <div className="isec">
        <h4>Colour</h4>
        {(['exposure', 'contrast', 'saturation', 'temperature', 'vignette'] as const).map((k) => (
          <Slider key={k} label={k[0].toUpperCase() + k.slice(1)} value={it.color[k]} min={k === 'vignette' ? 0 : -1} max={1} onChange={(v) => live.change((d: VideoItem) => { d.color[k] = v; })} onCommit={live.commit} />
        ))}
      </div>
      <div className="isec">
        <h4>Audio</h4>
        <Slider label="Volume" value={it.volumeDb} min={-40} max={12} step={0.5} onChange={(v) => live.change((d: VideoItem) => { d.volumeDb = v; })} onCommit={live.commit} fmt={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`} />
        <Slider label="Fade in" value={it.fadeIn} min={0} max={3} onChange={(v) => live.change((d: VideoItem) => { d.fadeIn = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(2)} s`} />
        <Slider label="Fade out" value={it.fadeOut} min={0} max={3} onChange={(v) => live.change((d: VideoItem) => { d.fadeOut = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(2)} s`} />
        <label className="row"><input type="checkbox" checked={it.muted} onChange={(e) => apply(it.id, {muted: e.target.checked})} /> Mute clip</label>
        <label className="row" title={asset?.enhancedAudioUrl ? '' : 'Enhanced audio not available for this file'}><input type="checkbox" disabled={!asset?.enhancedAudioUrl} checked={it.enhanceVoice && !!asset?.enhancedAudioUrl} onChange={(e) => apply(it.id, {enhanceVoice: e.target.checked})} /> Voice enhancement <span className="muted">(HPF · denoise · de-ess · compress)</span></label>
      </div>
      <div className="isec">
        <h4>Transition in</h4>
        <div className="row">
          <select className="select sm" value={it.transitionIn?.kind ?? 'cut'} onChange={(e) => apply(it.id, {transitionIn: e.target.value === 'cut' ? undefined : {kind: e.target.value as never, duration: it.transitionIn?.duration ?? 0.3}})}>{['cut', 'crossfade', 'dip-to-black', 'dip-to-white', 'push'].map((k) => <option key={k}>{k}</option>)}</select>
          {it.transitionIn ? <input className="input sm mono" style={{width: 80}} type="number" step={0.05} value={it.transitionIn.duration} onChange={(e) => apply(it.id, {transitionIn: {...it.transitionIn!, duration: Number(e.target.value)}})} /> : null}
        </div>
      </div>
    </>
  );
}

function TextProps({it}: {it: TextItem}) {
  const live = useLive(it.id);
  const aspect = useEditor((s) => s.cut()?.settings.aspect);
  return (
    <>
      <div className="isec">
        <h4>Text</h4>
        <CommitInput value={it.text} multiline rows={2} onCommit={(v) => apply(it.id, {text: v})} />
        {it.template === 'lower-third' || it.subtext !== undefined ? <CommitInput value={it.subtext ?? ''} placeholder="Subtext" onCommit={(v) => apply(it.id, {subtext: v})} /> : null}
        <p className="muted" style={{fontSize: 11}}>Wrap words in *asterisks* to colour them with the accent.</p>
      </div>
      <div className="isec">
        <h4>Style</h4>
        <div className="styles">
          {Object.entries(TITLE_STYLES).map(([k, v]) => (
            <div key={k} className={cx('stylecard', it.style.preset === k && 'on')} onClick={() => apply(it.id, {style: {...titleStyle(k as never, it.style.accent, aspect), color: k === 'boxed' ? v.color : it.style.color === '#0B0B0D' ? '#FFFFFF' : it.style.color}})}>
              <span className="sample" style={{fontFamily: v.fontFamily, fontWeight: v.fontWeight, textTransform: v.uppercase ? 'uppercase' : 'none', letterSpacing: `${v.letterSpacing}em`, background: v.background !== 'transparent' ? v.background : undefined, color: v.background !== 'transparent' ? v.color : '#fff', padding: v.background !== 'transparent' ? '2px 8px' : 0, borderRadius: 99}}>Aa Title</span>
              <small>{v.label}</small>
            </div>
          ))}
        </div>
        <Slider label="Size" value={it.style.fontSize} min={0.015} max={0.16} step={0.001} onChange={(v) => live.change((d: TextItem) => { d.style.fontSize = v; })} onCommit={live.commit} fmt={(v) => `${(v * 100).toFixed(1)}%`} />
        <Slider label="Weight" value={it.style.fontWeight} min={300} max={900} step={100} onChange={(v) => live.change((d: TextItem) => { d.style.fontWeight = v; })} onCommit={live.commit} fmt={(v) => String(v)} />
        <Slider label="Tracking" value={it.style.letterSpacing} min={-0.06} max={0.25} step={0.005} onChange={(v) => live.change((d: TextItem) => { d.style.letterSpacing = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(3)}em`} />
        <div className="grid3">
          <Field label="Text"><input type="color" value={it.style.color} onChange={(e) => live.change((d: TextItem) => { d.style.color = e.target.value; })} onBlur={live.commit} /></Field>
          <Field label="Accent"><input type="color" value={it.style.accent} onChange={(e) => live.change((d: TextItem) => { d.style.accent = e.target.value; })} onBlur={live.commit} /></Field>
          <Field label="Plate"><input type="color" value={it.style.background === 'transparent' ? '#000000' : it.style.background} onChange={(e) => live.change((d: TextItem) => { d.style.background = e.target.value; })} onBlur={live.commit} /></Field>
        </div>
        <div className="row wrap">
          <Seg small value={it.style.align} onChange={(v) => apply(it.id, (d: TextItem) => { d.style.align = v; })} options={[{value: 'left', label: 'Left'}, {value: 'center', label: 'Center'}, {value: 'right', label: 'Right'}]} />
          <label className="row"><input type="checkbox" checked={it.style.uppercase} onChange={(e) => apply(it.id, (d: TextItem) => { d.style.uppercase = e.target.checked; })} /> Caps</label>
          <label className="row"><input type="checkbox" checked={it.style.shadow} onChange={(e) => apply(it.id, (d: TextItem) => { d.style.shadow = e.target.checked; })} /> Shadow</label>
          {it.style.background !== 'transparent' ? <button className="btn sm ghost" onClick={() => apply(it.id, (d: TextItem) => { d.style.background = 'transparent'; })}>No plate</button> : null}
        </div>
      </div>
      <div className="isec">
        <h4>Position & motion</h4>
        <Slider label="X" value={it.position.x} min={0} max={1} onChange={(v) => live.change((d: TextItem) => { d.position.x = v; })} onCommit={live.commit} />
        <Slider label="Y" value={it.position.y} min={0} max={1} onChange={(v) => live.change((d: TextItem) => { d.position.y = v; })} onCommit={live.commit} />
        <Slider label="Max width" value={it.maxWidth} min={0.2} max={1} onChange={(v) => live.change((d: TextItem) => { d.maxWidth = v; })} onCommit={live.commit} />
        <div className="grid2">
          <Field label="In"><select className="select sm" value={it.animIn} onChange={(e) => apply(it.id, {animIn: e.target.value as never})}>{['none', 'fade', 'rise', 'pop', 'wipe', 'type'].map((k) => <option key={k}>{k}</option>)}</select></Field>
          <Field label="Out"><select className="select sm" value={it.animOut} onChange={(e) => apply(it.id, {animOut: e.target.value as never})}>{['none', 'fade'].map((k) => <option key={k}>{k}</option>)}</select></Field>
        </div>
        <Slider label="Anim time" value={it.animDuration} min={0.1} max={1.2} onChange={(v) => live.change((d: TextItem) => { d.animDuration = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(2)} s`} />
      </div>
    </>
  );
}

function AudioProps({it}: {it: AudioItem}) {
  const live = useLive(it.id);
  return (
    <div className="isec">
      <h4>Levels</h4>
      <Slider label="Volume" value={it.volumeDb} min={-48} max={6} step={0.5} onChange={(v) => live.change((d: AudioItem) => { d.volumeDb = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(1)} dB`} />
      <Slider label="Fade in" value={it.fadeIn} min={0} max={4} onChange={(v) => live.change((d: AudioItem) => { d.fadeIn = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(2)} s`} />
      <Slider label="Fade out" value={it.fadeOut} min={0} max={4} onChange={(v) => live.change((d: AudioItem) => { d.fadeOut = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(2)} s`} />
      <label className="row"><input type="checkbox" checked={it.duck} onChange={(e) => apply(it.id, {duck: e.target.checked})} /> Duck under speech</label>
      {it.duck ? <Slider label="Duck by" value={it.duckDb} min={-24} max={0} step={0.5} onChange={(v) => live.change((d: AudioItem) => { d.duckDb = v; })} onCommit={live.commit} fmt={(v) => `${v.toFixed(1)} dB`} /> : null}
      <NumField label="Source in (s)" value={it.in} onCommit={(v) => apply(it.id, {in: Math.max(0, v)})} />
    </div>
  );
}

function PlaceholderProps({it}: {it: PlaceholderItem}) {
  const assets = useEditor((s) => s.assets);
  const project = useEditor((s) => s.project);
  const videos = (project?.assetIds ?? []).map((id) => assets[id]).filter((a) => a?.kind === 'video');
  return (
    <div className="isec">
      <h4>Suggestion</h4>
      <CommitInput value={it.description} multiline rows={4} onCommit={(v) => apply(it.id, {description: v})} />
      <label className="row"><input type="checkbox" checked={it.includeInRender} onChange={(e) => apply(it.id, {includeInRender: e.target.checked})} /> Render this card in exports (not recommended)</label>
      <Field label="Replace with one of your clips">
        <select className="select sm" value="" onChange={(e) => {
          const a = assets[e.target.value];
          if (!a) return;
          useEditor.getState().apply((c) => ({...c, tracks: c.tracks.map((t) => ({...t, items: t.items.map((x) => (x.id === it.id ? videoItem({assetId: a.id, start: it.start, duration: Math.min(it.duration, a.duration), in: 0, muted: true, enhanceVoice: false, provenance: {source: 'human', detail: `Filled B-roll slot: ${it.description.slice(0, 60)}`}}) : x))}))}));
        }}>
          <option value="">Choose a clip…</option>
          {videos.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </Field>
      <p className="muted" style={{fontSize: 11.5}}>Or drag any clip from the media panel onto this slot. Placeholders are never exported unless you opt in.</p>
    </div>
  );
}

function CutSettings({cut, multi}: {cut: Cut; multi: number}) {
  const s = useEditor();
  const [busy, setBusy] = useState(false);
  const setCut = (fn: (c: Cut) => Cut) => s.apply(fn);
  const reframeTo = async (aspect: Aspect) => {
    setBusy(true);
    try { if (s.dirty) await s.save(); const r = await post(`/api/projects/${s.project!.id}/cuts/${cut.id}/reframe`, {aspect}); await s.refresh(); s.setActiveCut(r.cutId); toast(`New ${aspect} version created with re-computed reframing`, 'ok'); } catch (e) { toastError(e); }
    setBusy(false);
  };
  return (
    <div className="inspector">
      {multi > 1 ? <p className="muted">{multi} items selected — drag to move them together, or press ⌫ to delete.</p> : null}
      <div className="isec">
        <div className="row between"><h4>Cut</h4><Prov p={cut.provenance} /></div>
        <CommitInput value={cut.name} onCommit={(v) => setCut((c) => ({...c, name: v}))} />
        <p className="muted" style={{fontSize: 11.5}}>{cut.settings.width}×{cut.settings.height} · {cut.settings.fps} fps · {cut.strategy}</p>
      </div>
      <div className="isec">
        <h4>Aspect ratio</h4>
        <p className="muted" style={{fontSize: 11.5}}>Creates a new version with subject-aware reframing for the new shape.</p>
        <div className="row wrap">
          {(['9:16', '1:1', '4:5', '16:9'] as Aspect[]).map((a) => (
            <button key={a} className={cx('btn sm', cut.settings.aspect === a && 'on')} disabled={busy || cut.settings.aspect === a} onClick={() => reframeTo(a)}>
              {a === '16:9' ? <RectangleHorizontal size={12} /> : a === '1:1' ? <Square size={12} /> : <RectangleVertical size={12} />} {a}
            </button>
          ))}
        </div>
      </div>
      <div className="isec">
        <h4>Look</h4>
        <div className="styles">
          {Object.entries(LOOKS).map(([k, v]) => <div key={k} className={cx('stylecard', cut.look === k && 'on')} onClick={() => setCut((c) => ({...c, look: k as LookId}))}><span style={{fontWeight: 600}}>{v.label}</span><small>{v.description}</small></div>)}
        </div>
      </div>
      <div className="isec">
        <h4>Background</h4>
        <div className="row"><input type="color" value={cut.settings.background} onChange={(e) => setCut((c) => ({...c, settings: {...c.settings, background: e.target.value}}))} /><span className="mono muted">{cut.settings.background}</span></div>
      </div>
      <p className="muted" style={{fontSize: 11.5}}>Select a clip on the timeline to edit its framing, colour, audio, text and transitions.</p>
    </div>
  );
}

// ── Captions ─────────────────────────────────────────────────────────────

function CaptionsPanel() {
  const s = useEditor();
  const cut = s.cut();
  const playhead = useEditor((x) => x.playhead);
  const [selWord, setSelWord] = useState<string | null>(null);
  const words = useMemo(() => (cut ? deriveWords({...cut, captions: {...cut.captions, overrides: {}, removeFillers: false}}, s.transcripts) : []), [cut, s.transcripts]);
  if (!cut) return null;
  const style = cut.captions.style;
  const setStyle = (patch: Partial<CaptionStyle>) => s.apply((c) => ({...c, captions: {...c.captions, style: {...c.captions.style, ...patch}}}));
  const setCaptions = (patch: Partial<Cut['captions']>) => s.apply((c) => ({...c, captions: {...c.captions, ...patch}}));
  const ov = cut.captions.overrides;
  const setOv = (id: string, patch: Record<string, unknown>) => s.apply((c) => ({...c, captions: {...c.captions, overrides: {...c.captions.overrides, [id]: {...c.captions.overrides[id], ...patch}}}}));
  const live = useMemo(() => deriveWords(cut, s.transcripts), [cut, s.transcripts]);
  const groups = groupWords(live, style);
  const sw = selWord ? words.find((w) => w.id === selWord) : null;
  return (
    <div className="inspector">
      <div className="isec">
        <div className="row between"><h4>Captions</h4><label className="row"><input type="checkbox" checked={cut.captions.enabled} onChange={(e) => setCaptions({enabled: e.target.checked})} /> On</label></div>
        <div className="styles">
          {(Object.keys(CAPTION_STYLES) as CaptionStyleId[]).map((k) => {
            const v = CAPTION_STYLES[k];
            return (
              <div key={k} className={cx('stylecard', style.preset === k && 'on')} onClick={() => setStyle({...captionStyle(k, s.project?.brief.brandColor, cut.settings.aspect)})} title={v.description}>
                <span className="sample" style={{fontFamily: v.fontFamily, fontWeight: v.fontWeight, textTransform: v.uppercase ? 'uppercase' : 'none', color: v.preset === 'editorial-reveal' ? 'rgba(255,255,255,.5)' : '#fff'}}>
                  so <span style={{color: v.preset === 'karaoke-pill' ? '#111' : v.activeColor, background: v.preset === 'karaoke-pill' ? v.background : v.preset === 'clean-box' ? 'transparent' : undefined, padding: v.preset === 'karaoke-pill' ? '0 4px' : 0, borderRadius: 4}}>this</span> works
                </span>
                <small>{v.label}</small>
              </div>
            );
          })}
        </div>
        <Slider label="Size" value={style.fontSize} min={0.015} max={0.1} step={0.001} onChange={(v) => setStyle({fontSize: v})} fmt={(v) => `${(v * 100).toFixed(1)}%`} />
        <Slider label="Height" value={style.y} min={0.1} max={0.92} onChange={(v) => setStyle({y: v})} fmt={(v) => `${Math.round(v * 100)}%`} />
        <Slider label="Words/line" value={style.maxWords} min={1} max={12} step={1} onChange={(v) => setStyle({maxWords: v})} fmt={(v) => String(v)} />
        <div className="row wrap">
          <label className="row"><input type="checkbox" checked={style.uppercase} onChange={(e) => setStyle({uppercase: e.target.checked})} /> Caps</label>
          <label className="row"><input type="checkbox" checked={style.highlightActiveWord} onChange={(e) => setStyle({highlightActiveWord: e.target.checked})} /> Highlight word</label>
          <label className="row"><input type="checkbox" checked={cut.captions.removeFillers} onChange={(e) => setCaptions({removeFillers: e.target.checked})} /> Hide fillers</label>
          <input type="color" title="Highlight colour" value={/^#/.test(style.activeColor) ? style.activeColor : '#ffd43b'} onChange={(e) => setStyle({activeColor: e.target.value})} />
        </div>
        <p className="muted" style={{fontSize: 11.5}}>{groups.length} caption groups · word timings follow your clips automatically when you trim or move them.</p>
      </div>
      <div className="isec">
        <h4>Words</h4>
        {sw ? (
          <div className="card tight col gap8">
            <div className="row between"><span className="mono muted">{tc(sw.start)}</span><button className="btn sm ghost" onClick={() => setSelWord(null)}>Done</button></div>
            <CommitInput value={ov[sw.id]?.text ?? sw.text} onCommit={(v) => setOv(sw.id, {text: v})} />
            <div className="row wrap">
              <button className={cx('btn sm', ov[sw.id]?.emphasis && 'on')} onClick={() => setOv(sw.id, {emphasis: !ov[sw.id]?.emphasis})}><Star size={12} /> Emphasis</button>
              <button className={cx('btn sm', ov[sw.id]?.breakAfter && 'on')} onClick={() => setOv(sw.id, {breakAfter: !ov[sw.id]?.breakAfter})}><CornerDownLeft size={12} /> Break after</button>
              <button className={cx('btn sm', ov[sw.id]?.hidden && 'on')} onClick={() => setOv(sw.id, {hidden: !ov[sw.id]?.hidden})}><EyeOff size={12} /> Hide</button>
            </div>
          </div>
        ) : <p className="muted" style={{fontSize: 11.5}}>Click a word to seek; double-click to edit text, emphasis and line breaks.</p>}
        <div className="words">
          {words.map((w) => {
            const o = ov[w.id] ?? {};
            const now = playhead >= w.start && playhead < w.end;
            return (
              <span key={w.id} className={cx('word', now && 'now', selWord === w.id && 'sel', o.hidden && 'hidden', o.emphasis && 'emph', o.breakAfter && 'brk')} style={cut.captions.removeFillers && isFiller(w.text) && !o.text ? {opacity: 0.4} : undefined}
                onClick={() => s.seek(w.start + 0.01)} onDoubleClick={() => setSelWord(w.id)}>{o.text ?? w.text}</span>
            );
          })}
          {!words.length ? <span className="muted">No transcribed speech under the main track.</span> : null}
        </div>
      </div>
    </div>
  );
}
