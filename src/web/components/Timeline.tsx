import React, {memo, useEffect, useMemo, useRef, useState} from 'react';
import {Lock, Unlock, Volume2, VolumeX, Eye, EyeOff} from 'lucide-react';
import {useEditor} from '../store/editor';
import {cx} from '../lib/util';
import type {Asset, Cut, TimelineItem, Track} from '../../shared/types';
import {cutDuration, findItem, insertItem, itemEnd, moveItem, snap, snapPoints, trackAccepts, trimItem} from '../../shared/timeline';
import {audioItem, videoItem} from '../../shared/factory';

const HEAD = 138;
const trackH = (t: Track) => (t.kind === 'text' ? 34 : 46);

export function Timeline() {
  const cut = useEditor((s) => s.cut());
  const pps = useEditor((s) => s.pps);
  const selection = useEditor((s) => s.selection);
  const assets = useEditor((s) => s.assets);
  const range = useEditor((s) => s.range);
  const scroller = useRef<HTMLDivElement>(null);
  const heads = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(300);
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [dropTrack, setDropTrack] = useState<string | null>(null);

  const total = cut ? cutDuration(cut) : 0;
  const width = Math.max((total + 8) * pps, (scroller.current?.clientWidth ?? 800));

  useEffect(() => {
    const fit = () => {
      const w = (scroller.current?.clientWidth ?? 900) - 40;
      useEditor.getState().set({pps: Math.max(4, Math.min(800, w / Math.max(1, total)))});
    };
    window.addEventListener('uve-fit', fit);
    return () => window.removeEventListener('uve-fit', fit);
  }, [total]);
  // Fit on first load of a cut
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (cut && fitted.current !== cut.id && total > 0) { fitted.current = cut.id; window.dispatchEvent(new CustomEvent('uve-fit')); }
  }, [cut?.id, total]);

  // Follow the playhead while playing.
  useEffect(() => useEditor.subscribe((s, prev) => {
    if (!s.playing || s.playhead === prev.playhead || !scroller.current) return;
    const x = s.playhead * s.pps;
    const el = scroller.current;
    if (x > el.scrollLeft + el.clientWidth - 60 || x < el.scrollLeft) el.scrollLeft = Math.max(0, x - 80);
  }), []);

  if (!cut) return null;

  const timeAt = (clientX: number) => {
    const el = scroller.current!;
    const r = el.getBoundingClientRect();
    return Math.max(0, (clientX - r.left + el.scrollLeft) / pps);
  };

  const scrub = (e: React.PointerEvent) => {
    const st = useEditor.getState();
    const move = (ev: PointerEvent) => st.seek(timeAt(ev.clientX));
    st.seek(timeAt(e.clientX));
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', () => window.removeEventListener('pointermove', move), {once: true});
  };

  const startDrag = (e: React.PointerEvent, item: TimelineItem, mode: 'move' | 'l' | 'r') => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const st = useEditor.getState();
    const base = st.cut()!;
    const found = findItem(base, item.id);
    if (!found || found.track.locked) return;
    let sel = st.selection;
    if (e.shiftKey) sel = sel.includes(item.id) ? sel.filter((x) => x !== item.id) : [...sel, item.id];
    else if (!sel.includes(item.id)) sel = [item.id];
    st.select(sel);
    const x0 = e.clientX;
    const exclude = new Set(sel);
    const beats = base.markers.filter((m) => m.kind === 'beat').map((m) => m.t);
    const points = snapPoints(base, exclude, [st.playhead, ...beats]);
    const thr = 8 / st.pps;
    let moved = false;
    st.beginGesture();
    const onMove = (ev: PointerEvent) => {
      const dt = (ev.clientX - x0) / st.pps;
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      const s = useEditor.getState();
      if (mode === 'move') {
        let start = found.item.start + dt;
        let snapped: number | null = null;
        if (s.snapping) {
          const a = snap(start, points, thr);
          const b = snap(start + found.item.duration, points, thr);
          if (a.snappedTo !== null && (b.snappedTo === null || Math.abs(a.t - start) <= Math.abs(b.t - start - found.item.duration))) { start = a.t; snapped = a.snappedTo; }
          else if (b.snappedTo !== null) { start = b.t - found.item.duration; snapped = b.snappedTo; }
        }
        setSnapLine(snapped);
        const under = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-track]') as HTMLElement | null;
        const targetTrack = under?.dataset.track;
        const delta = start - found.item.start;
        s.live((b) => {
          let c = b;
          for (const id of sel) {
            const f = findItem(c, id);
            if (!f) continue;
            const tTrack = id === item.id && targetTrack && targetTrack !== f.track.id ? targetTrack : undefined;
            c = moveItem(c, id, Math.max(0, f.item.start + (id === item.id ? 0 : 0) + (findItem(b, id)!.item.start - f.item.start) + delta), {ripple: s.ripple && sel.length === 1, trackId: tTrack, assets: s.assetLookup});
          }
          return c;
        });
      } else {
        const edgeT = mode === 'l' ? found.item.start : itemEnd(found.item);
        let t = edgeT + dt;
        let snapped: number | null = null;
        if (s.snapping) { const r = snap(t, points, thr); t = r.t; snapped = r.snappedTo; }
        setSnapLine(snapped);
        s.live((b) => trimItem(b, item.id, mode === 'l' ? 'start' : 'end', t, {ripple: s.ripple, assets: s.assetLookup}));
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      setSnapLine(null);
      useEditor.getState().endGesture();
      if (!moved && mode === 'move' && !e.shiftKey) useEditor.getState().seek(Math.max(item.start, Math.min(itemEnd(item) - 0.01, timeAt(x0))));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, {once: true});
  };

  const onDrop = (e: React.DragEvent, track: Track) => {
    e.preventDefault();
    setDropTrack(null);
    const id = e.dataTransfer.getData('text/uve-asset');
    const st = useEditor.getState();
    const a = st.assets[id];
    if (!a) return;
    const t = timeAt(e.clientX);
    const c = st.cut()!;
    let target = track;
    const isVisual = a.kind === 'video' || a.kind === 'image';
    if (isVisual && !trackAccepts(track.kind, 'video')) target = c.tracks.find((x) => x.kind === 'overlay') ?? track;
    if (a.kind === 'audio' && track.kind !== 'audio') target = c.tracks.find((x) => x.kind === 'audio' && (a.tags.includes('sfx') ? x.name.includes('SFX') : x.name.includes('Music'))) ?? c.tracks.find((x) => x.kind === 'audio')!;
    let it: TimelineItem;
    if (a.kind === 'video') it = videoItem({assetId: a.id, start: t, duration: Math.min(a.duration, target.kind === 'overlay' ? 4 : a.duration), in: 0, provenance: {source: 'human', detail: 'Placed by you'}, enhanceVoice: false});
    else if (a.kind === 'image') it = {id: `img_${Date.now()}`, type: 'image', assetId: a.id, start: t, duration: 3, fit: 'cover', framing: [{t: 0, value: {x: 0.5, y: 0.5, zoom: 1}, ease: 'ease'}, {t: 3, value: {x: 0.5, y: 0.5, zoom: 1.06}, ease: 'linear'}], opacity: 1, provenance: {source: 'human'}};
    else it = audioItem({assetId: a.id, start: t, duration: a.duration, role: a.tags.includes('music') ? 'music' : a.tags.includes('sfx') ? 'sfx' : 'voice', provenance: {source: 'human', detail: 'Placed by you'}});
    // Dropping onto a B-roll placeholder replaces it.
    const ph = target.items.find((x) => x.type === 'placeholder' && t >= x.start && t < itemEnd(x));
    if (ph && it.type === 'video') { it.start = ph.start; it.duration = Math.min(ph.duration, a.duration); }
    st.apply((cc) => {
      let n = cc;
      if (ph && it.type === 'video') n = {...n, tracks: n.tracks.map((tr) => (tr.id === target.id ? {...tr, items: tr.items.filter((x) => x.id !== ph.id)} : tr))};
      return insertItem(n, target.id, it, {ripple: st.ripple});
    });
    st.select([it.id]);
  };

  const toggleTrack = (id: string, key: 'muted' | 'locked' | 'hidden') => useEditor.getState().apply((c) => ({...c, tracks: c.tracks.map((t) => (t.id === id ? {...t, [key]: !t[key]} : t))}));

  // ruler ticks
  const steps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
  const major = steps.find((s) => s * pps >= 80) ?? 120;
  const ticks: number[] = [];
  for (let t = 0; t <= width / pps; t += major) ticks.push(t);
  const beats = cut.markers.filter((m) => m.kind === 'beat');
  const showBeats = beats.length > 1 && (beats[1].t - beats[0].t) * pps > 8;

  return (
    <div className="timeline" style={{height}}>
      <div className="tl-resize" onPointerDown={(e) => {
        const y0 = e.clientY; const h0 = height;
        const mv = (ev: PointerEvent) => setHeight(Math.max(160, Math.min(window.innerHeight * 0.7, h0 - (ev.clientY - y0))));
        window.addEventListener('pointermove', mv);
        window.addEventListener('pointerup', () => window.removeEventListener('pointermove', mv), {once: true});
      }} />
      <div className="tl-body">
        <div className="tl-heads" ref={heads}>
          <div style={{height: 26, borderBottom: '1px solid var(--line)'}} />
          {cut.tracks.map((t) => (
            <div key={t.id} className={cx('tl-head', t.kind === 'text' && 'short')}>
              <span className="nm ellipsis" title={t.name}>{t.name}</span>
              {t.kind === 'video' || t.kind === 'audio' || t.kind === 'overlay' ? <button className={cx(t.muted && 'on')} title={t.muted ? 'Unmute' : 'Mute'} onClick={() => toggleTrack(t.id, 'muted')}>{t.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}</button> : null}
              {t.kind !== 'audio' ? <button className={cx(t.hidden && 'on')} title={t.hidden ? 'Show' : 'Hide'} onClick={() => toggleTrack(t.id, 'hidden')}>{t.hidden ? <EyeOff size={13} /> : <Eye size={13} />}</button> : null}
              <button className={cx(t.locked && 'on')} title={t.locked ? 'Unlock' : 'Lock (also protects from regeneration)'} onClick={() => toggleTrack(t.id, 'locked')}>{t.locked ? <Lock size={12} /> : <Unlock size={12} />}</button>
            </div>
          ))}
        </div>
        <div className="tl-scroll" ref={scroller}
          onScroll={(e) => { if (heads.current) heads.current.scrollTop = (e.target as HTMLElement).scrollTop; }}
          onWheel={(e) => {
            if (!(e.ctrlKey || e.metaKey)) return;
            e.preventDefault();
            const el = scroller.current!;
            const t = timeAt(e.clientX);
            const np = Math.max(4, Math.min(800, pps * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
            useEditor.getState().set({pps: np});
            requestAnimationFrame(() => { el.scrollLeft = t * np - (e.clientX - el.getBoundingClientRect().left); });
          }}>
          <div className="tl-canvas" style={{width}}>
            <div className="ruler" onPointerDown={scrub}>
              {ticks.map((t) => <div key={t} className="t" style={{left: t * pps}}>{fmtRuler(t)}</div>)}
              {ticks.map((t) => [0.25, 0.5, 0.75].map((f) => <div key={`${t}-${f}`} className="t minor" style={{left: (t + major * f) * pps}} />))}
              {cut.markers.filter((m) => m.kind === 'section').map((m) => <div key={m.id} className="mk" style={{left: m.t * pps}}>{m.label}</div>)}
              {range ? <div className="range" style={{left: range[0] * pps, width: Math.max(2, (range[1] - range[0]) * pps)}} /> : null}
            </div>
            {showBeats ? beats.map((b) => <div key={b.id} className="beatline" style={{left: b.t * pps}} />) : null}
            {range ? <div style={{position: 'absolute', top: 26, bottom: 0, left: range[0] * pps, width: (range[1] - range[0]) * pps, background: 'rgba(91,157,255,.06)', pointerEvents: 'none'}} /> : null}
            {cut.tracks.map((t) => (
              <div key={t.id} data-track={t.id} className={cx('tl-track', t.kind === 'text' && 'short', t.locked && 'locked', dropTrack === t.id && 'drop-target')}
                onPointerDown={(e) => { if (e.target === e.currentTarget) { useEditor.getState().select([]); useEditor.getState().seek(timeAt(e.clientX)); } }}
                onDragOver={(e) => { e.preventDefault(); setDropTrack(t.id); }} onDragLeave={() => setDropTrack(null)} onDrop={(e) => onDrop(e, t)}
                style={{opacity: t.hidden ? 0.45 : 1}}>
                {t.items.map((it) => <Clip key={it.id} item={it} track={t} pps={pps} selected={selection.includes(it.id)} asset={'assetId' in it ? assets[it.assetId] : undefined} onDown={startDrag} />)}
              </div>
            ))}
            <PlayheadLine pps={pps} />
            {snapLine !== null ? <div className="snapline" style={{left: snapLine * pps}} /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

const fmtRuler = (t: number) => {
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${s < 10 ? '0' : ''}${Number.isInteger(s) ? s : s.toFixed(2)}`;
};

function PlayheadLine({pps}: {pps: number}) {
  const t = useEditor((s) => s.playhead);
  return <div className="tl-playhead" style={{left: t * pps}} />;
}

const PROV_COLOR: Record<string, string> = {'user-file': '#7dd3fc', reference: '#c4b5fd', analytics: '#86efac', model: '#fbbf24', heuristic: '#fdba74', human: '#f4f4f5', 'generated-asset': '#f9a8d4', placeholder: '#ffd43b'};

const Clip = memo(function Clip({item, track, pps, selected, asset, onDown}: {item: TimelineItem; track: Track; pps: number; selected: boolean; asset?: Asset; onDown: (e: React.PointerEvent, it: TimelineItem, mode: 'move' | 'l' | 'r') => void}) {
  const left = item.start * pps;
  const w = Math.max(3, item.duration * pps);
  const kind = item.type === 'audio' ? `audio ${item.role}` : item.type;
  const label = item.type === 'text' ? item.text : item.type === 'placeholder' ? item.description : item.label ?? asset?.name ?? item.type;
  return (
    <div className={cx('clip', kind, selected && 'sel')} style={{left, width: w}} onPointerDown={(e) => onDown(e, item, 'move')} title={`${label}\n${item.provenance.detail ?? item.provenance.source}`}>
      {item.type === 'video' && asset?.filmstrip ? <Filmstrip item={item} asset={asset} pps={pps} width={w} /> : null}
      {item.type === 'audio' && asset?.waveform ? <Wave peaks={asset.waveform} from={item.in} dur={item.duration} width={w} /> : null}
      {item.type === 'video' && item.transitionIn && item.transitionIn.kind !== 'cut' ? <div className="tr" style={{width: item.transitionIn.duration * pps}} title={item.transitionIn.kind} /> : null}
      <div className="lbl" style={item.type === 'text' ? {top: 9} : undefined}>
        <i style={{background: PROV_COLOR[item.provenance.source] ?? '#888'}} />
        {item.provenance.humanEdited ? <span className="edited">EDITED</span> : null}
        <span className="ellipsis">{label}</span>
      </div>
      {selected && (item.type === 'video' || item.type === 'image') ? item.framing.filter((k) => k.t > 0.01).map((k) => <div key={k.t} className="kfd" style={{left: k.t * pps}} />) : null}
      {!track.locked ? <><div className="h l" onPointerDown={(e) => onDown(e, item, 'l')} /><div className="h r" onPointerDown={(e) => onDown(e, item, 'r')} /></> : null}
    </div>
  );
});

function Filmstrip({item, asset, pps, width}: {item: Extract<TimelineItem, {type: 'video'}>; asset: Asset; pps: number; width: number}) {
  const fs = asset.filmstrip!;
  const h = 38;
  const scale = h / fs.tileHeight;
  const tw = fs.tileWidth * scale;
  const n = Math.min(60, Math.ceil(width / tw));
  const rows = Math.ceil(fs.frames / fs.columns);
  const tiles = useMemo(() => Array.from({length: n}, (_, k) => {
    const tl = (k * tw + tw / 2) / pps;
    const src = item.in + tl * item.speed;
    const idx = Math.max(0, Math.min(fs.frames - 1, Math.floor(src / fs.interval)));
    return {col: idx % fs.columns, row: Math.floor(idx / fs.columns)};
  }), [n, tw, pps, item.in, item.speed, fs]);
  return (
    <div className="strip">
      {tiles.map((t, k) => <div key={k} style={{width: tw, backgroundImage: `url(${fs.url})`, backgroundSize: `${fs.columns * tw}px ${rows * h}px`, backgroundPosition: `${-t.col * tw}px ${-t.row * h}px`}} />)}
    </div>
  );
}

function Wave({peaks, from, dur, width}: {peaks: number[]; from: number; dur: number; width: number}) {
  const d = useMemo(() => {
    const a = Math.floor(from * 20);
    const b = Math.min(peaks.length, Math.ceil((from + dur) * 20));
    const seg = peaks.slice(a, b);
    const n = Math.max(2, Math.min(seg.length, Math.floor(width / 2)));
    const pts: number[] = [];
    for (let i = 0; i < n; i++) {
      const s0 = Math.floor((i / n) * seg.length);
      const s1 = Math.max(s0 + 1, Math.floor(((i + 1) / n) * seg.length));
      pts.push(Math.max(...seg.slice(s0, s1), 0));
    }
    const top = pts.map((v, i) => `${(i / (n - 1)) * 100},${20 - v * 18}`).join(' ');
    const bot = pts.map((v, i) => `${((n - 1 - i) / (n - 1)) * 100},${20 + pts[n - 1 - i] * 18}`).join(' ');
    return `M0,20 L${top} L${bot} Z`;
  }, [peaks, from, dur, width]);
  return <svg className="wave" viewBox="0 0 100 40" preserveAspectRatio="none"><path d={d} fill="rgba(255,255,255,.55)" /></svg>;
}
