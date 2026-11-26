import React, {useCallback, useEffect, useRef, useState} from 'react';
import type {PlayerRef} from '@remotion/player';
import {
  Undo2, Redo2, Scissors, Trash2, Magnet, Waves, Type, Play, Pause, SkipBack, SkipForward, ZoomIn, ZoomOut, Maximize2, ShieldAlert,
  RefreshCw, Keyboard, Eye, EyeOff, Film,
} from 'lucide-react';
import {useEditor} from '../store/editor';
import {post, get} from '../lib/api';
import {cx, tc, navigate} from '../lib/util';
import {Modal, toast, toastError} from './ui';
import {PreviewPlayer, usePreviewInput} from './Preview';
import {Timeline} from './Timeline';
import {Inspector} from './Inspector';
import {cutDuration, deleteItems, findItem, splitAt, insertItem, itemEnd} from '../../shared/timeline';
import {makeTrack, textItem, trackByName} from '../../shared/factory';
import type {Project, TextTemplate, Track} from '../../shared/types';

export function Editor() {
  const s = useEditor();
  const cut = s.cut();
  const player = useRef<PlayerRef>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({w: 600, h: 500});
  const [help, setHelp] = useState(false);
  const [regen, setRegen] = useState(false);
  const input = usePreviewInput(cut, s.assets, s.transcripts, {placeholders: s.showPlaceholders, safeZones: s.safeZones ? (s.project?.brief.platform ?? 'instagram-reels') : null});
  const fps = cut?.settings.fps ?? 30;
  const total = cut ? cutDuration(cut, false) : 0;

  useEffect(() => {
    const el = viewer.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setBox({w: e.contentRect.width - 28, h: e.contentRect.height - 28}));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Player → store
  useEffect(() => {
    const p = player.current;
    if (!p) return;
    const onFrame = (e: {detail: {frame: number}}) => useEditor.getState().setPlayhead(e.detail.frame / fps);
    const onPlay = () => useEditor.getState().set({playing: true});
    const onPause = () => useEditor.getState().set({playing: false});
    p.addEventListener('frameupdate', onFrame as never);
    p.addEventListener('play', onPlay);
    p.addEventListener('pause', onPause);
    return () => { p.removeEventListener('frameupdate', onFrame as never); p.removeEventListener('play', onPlay); p.removeEventListener('pause', onPause); };
  }, [fps, input !== null, cut?.id]);
  // store seek → player
  useEffect(() => {
    if (s.seekRequest && player.current) player.current.seekTo(Math.round(s.seekRequest.t * fps));
  }, [s.seekRequest, fps]);

  const togglePlay = useCallback(() => {
    const p = player.current;
    if (!p) return;
    if (p.isPlaying()) p.pause(); else p.play();
  }, []);

  const split = () => {
    const st = useEditor.getState();
    const c = st.cut();
    if (!c) return;
    const ids = st.selection.length ? st.selection : undefined;
    st.apply((x) => splitAt(x, st.playhead, ids));
  };
  const remove = (ripple: boolean) => {
    const st = useEditor.getState();
    if (!st.selection.length) return;
    st.apply((x) => deleteItems(x, st.selection, {ripple: ripple || st.ripple}));
    st.select([]);
  };
  const addText = (template: TextTemplate) => {
    const st = useEditor.getState();
    const c = st.cut();
    if (!c) return;
    // Prefer the natural text track, but never overwrite existing text: use a free text track or add one.
    const preferred = template === 'title' || template === 'cta' ? trackByName(c, 'T1') : trackByName(c, 'T2');
    const free = (t: Track) => !t.locked && !t.items.some((x) => x.start < st.playhead + 2.5 && itemEnd(x) > st.playhead);
    let track = preferred && free(preferred) ? preferred : c.tracks.find((t) => t.kind === 'text' && free(t));
    if (!track) {
      track = makeTrack('text', `T${c.tracks.filter((t) => t.kind === 'text').length + 1} · Text`);
      const newTrack = track;
      st.apply((x) => ({...x, tracks: [newTrack, ...x.tracks]}));
    }
    const accent = st.project?.brief.brandColor;
    const label = {title: 'Your headline', 'lower-third': st.project?.brief.speakerName || 'Name Surname', callout: 'Key point', cta: st.project?.brief.ctaText || 'Follow for more', chapter: '01 · Chapter', kicker: 'NEW'}[template];
    const it = textItem(template, label, {start: st.playhead, duration: 2.5, subtext: template === 'lower-third' ? st.project?.brief.speakerTitle || 'Title' : undefined}, c.settings.aspect, accent);
    const tid = track.id;
    st.apply((x) => insertItem(x, tid, it));
    st.select([it.id]);
  };

  // ── Keyboard shortcuts ──
  useEffect(() => {
    const onHelp = () => setHelp(true);
    window.addEventListener('uve-help', onHelp);
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target as HTMLElement).isContentEditable) return;
      const st = useEditor.getState();
      const mod = e.metaKey || e.ctrlKey;
      const fr = 1 / fps;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) st.redo(); else st.undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); st.redo(); return; }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); void st.save(); toast('Saved'); return; }
      if (mod && e.key.toLowerCase() === 'b') { e.preventDefault(); split(); return; }
      if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); st.select(st.cut()?.tracks.flatMap((t) => t.items.map((i) => i.id)) ?? []); return; }
      switch (e.key) {
        case ' ': e.preventDefault(); togglePlay(); break;
        case 's': case 'S': if (!mod) split(); break;
        case 'Delete': case 'Backspace': e.preventDefault(); remove(e.shiftKey); break;
        case 'ArrowLeft': e.preventDefault(); player.current?.pause(); st.seek(Math.max(0, st.playhead - (e.shiftKey ? 1 : fr))); break;
        case 'ArrowRight': e.preventDefault(); player.current?.pause(); st.seek(st.playhead + (e.shiftKey ? 1 : fr)); break;
        case 'j': case 'J': st.seek(Math.max(0, st.playhead - 2)); break;
        case 'k': case 'K': player.current?.pause(); break;
        case 'l': case 'L': player.current?.play(); break;
        case 'Home': st.seek(0); break;
        case 'End': st.seek(total); break;
        case 'i': case 'I': st.set({range: [st.playhead, Math.max(st.playhead + 0.5, st.range?.[1] ?? st.playhead + 3)]}); break;
        case 'o': case 'O': st.set({range: [Math.min(st.range?.[0] ?? 0, st.playhead - 0.5), st.playhead]}); break;
        case 'x': case 'X': st.set({range: null}); break;
        case 'r': case 'R': st.set({ripple: !st.ripple}); toast(`Ripple ${!st.ripple ? 'on' : 'off'}`); break;
        case 'n': case 'N': st.set({snapping: !st.snapping}); toast(`Snapping ${!st.snapping ? 'on' : 'off'}`); break;
        case 't': case 'T': addText('title'); break;
        case '=': case '+': st.set({pps: Math.min(800, st.pps * 1.25)}); break;
        case '-': case '_': st.set({pps: Math.max(4, st.pps / 1.25)}); break;
        case 'Escape': st.select([]); st.set({range: null}); break;
        case '?': setHelp(true); break;
        case 'ArrowUp': case 'ArrowDown': {
          // jump to previous/next edit point
          e.preventDefault();
          const c = st.cut();
          if (!c) break;
          const pts = [...new Set(c.tracks.flatMap((t) => t.items.flatMap((i) => [i.start, itemEnd(i)])))].sort((a, b) => a - b);
          const t = e.key === 'ArrowUp' ? [...pts].reverse().find((p) => p < st.playhead - 1e-3) : pts.find((p) => p > st.playhead + 1e-3);
          if (t !== undefined) st.seek(t);
          break;
        }
        default: break;
      }
    };
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('keydown', k); window.removeEventListener('uve-help', onHelp); };
  }, [fps, total, togglePlay]);

  if (!s.project) return null;
  if (!cut) return (
    <div className="page"><div className="empty">No cut yet. <a href={`#/p/${s.project.id}/cuts`}>Generate first cuts</a> from your footage, or start from an empty timeline:
      <div className="mt12"><button className="btn" onClick={() => {
        import('../../shared/factory').then(({emptyCut}) => {
          const c = emptyCut('Manual edit', s.project!.brief.platform === 'youtube' ? '16:9' : '9:16', {accent: s.project!.brief.brandColor});
          s.patchProject((p) => ({...p, cuts: [...p.cuts, c], activeCutId: c.id}));
        });
      }}><Film size={14} /> Empty timeline</button></div></div></div>
  );
  const hist = s.history[cut.id];
  const sel = s.selection.length === 1 ? findItem(cut, s.selection[0]) : null;
  return (
    <div className="editor">
      <div className="ed-top">
        <LeftPanel />
        <div className="ed-center">
          <div className="viewer" ref={viewer}>
            {input && total > 0 ? <PreviewPlayer ref={player} input={input} maxHeight={Math.max(200, box.h)} maxWidth={Math.max(200, box.w)} clickToPlay={false} /> : <div className="muted">Empty timeline — drag media from the left.</div>}
          </div>
          <div className="transport">
            <button className="btn icon sm ghost" title="Start (Home)" onClick={() => s.seek(0)}><SkipBack size={14} /></button>
            <button className="btn icon sm" title="Play / pause (Space)" onClick={togglePlay}>{s.playing ? <Pause size={14} /> : <Play size={14} />}</button>
            <button className="btn icon sm ghost" title="End (End)" onClick={() => s.seek(total)}><SkipForward size={14} /></button>
            <Playhead fps={fps} /><span className="tc small">/ {tc(total, fps)}</span>
            <div className="grow" />
            <select className="select sm" style={{width: 'auto'}} value={cut.id} onChange={(e) => s.setActiveCut(e.target.value)} title="Active cut">
              {s.project.cuts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button className={cx('btn sm', s.safeZones && 'on')} title="Show platform safe zones" onClick={() => s.set({safeZones: !s.safeZones})}><ShieldAlert size={13} /> Safe zones</button>
            <button className={cx('btn sm', s.showPlaceholders && 'on')} title="Show B-roll placeholders in preview" onClick={() => s.set({showPlaceholders: !s.showPlaceholders})}>{s.showPlaceholders ? <Eye size={13} /> : <EyeOff size={13} />} Placeholders</button>
          </div>
        </div>
        <div className="ed-right"><Inspector /></div>
      </div>
      <div>
        <div className="toolbar">
          <button className="btn icon sm ghost" title="Undo (⌘Z)" disabled={!hist?.past.length} onClick={s.undo}><Undo2 size={15} /></button>
          <button className="btn icon sm ghost" title="Redo (⇧⌘Z)" disabled={!hist?.future.length} onClick={s.redo}><Redo2 size={15} /></button>
          <span className="sep" />
          <button className="btn sm" title="Split at playhead (S)" onClick={split}><Scissors size={13} /> Split</button>
          <button className="btn sm" title="Delete (⌫) · Ripple delete (⇧⌫)" disabled={!s.selection.length} onClick={() => remove(false)}><Trash2 size={13} /> Delete</button>
          <span className="sep" />
          <button className={cx('btn sm', s.ripple && 'on')} title="Ripple editing (R): trims and deletes close gaps; the main track keeps every track in sync" onClick={() => s.set({ripple: !s.ripple})}><Waves size={13} /> Ripple</button>
          <button className={cx('btn sm', s.snapping && 'on')} title="Snapping (N): edges, playhead, markers, beats" onClick={() => s.set({snapping: !s.snapping})}><Magnet size={13} /> Snap</button>
          <span className="sep" />
          <div className="seg sm" title="Add text at playhead">
            <button onClick={() => addText('title')}><Type size={12} /> Title</button>
            <button onClick={() => addText('lower-third')}>Lower third</button>
            <button onClick={() => addText('callout')}>Callout</button>
            <button onClick={() => addText('cta')}>CTA</button>
          </div>
          <span className="sep" />
          <button className={cx('btn sm', !!s.range && 'on')} title="Set a range with I / O, then regenerate only that section" onClick={() => {
            if (!s.range) s.set({range: [Math.max(0, s.playhead - 2), Math.min(total, s.playhead + 3)]});
            setRegen(true);
          }}><RefreshCw size={13} /> Regenerate section</button>
          {s.range ? <span className="mono muted">{tc(s.range[0], fps)} → {tc(s.range[1], fps)}</span> : null}
          <div className="grow" />
          {sel ? <span className="muted" style={{fontSize: 12}}>{sel.track.name} · {tc(sel.item.start, fps)} · {(sel.item.duration).toFixed(2)} s</span> : s.selection.length > 1 ? <span className="muted">{s.selection.length} selected</span> : null}
          <button className="btn icon sm ghost" title="Zoom out (−)" onClick={() => s.set({pps: Math.max(4, s.pps / 1.25)})}><ZoomOut size={14} /></button>
          <button className="btn icon sm ghost" title="Zoom in (+)" onClick={() => s.set({pps: Math.min(800, s.pps * 1.25)})}><ZoomIn size={14} /></button>
          <button className="btn icon sm ghost" title="Fit timeline" onClick={() => window.dispatchEvent(new CustomEvent('uve-fit'))}><Maximize2 size={14} /></button>
          <button className="btn icon sm ghost" title="Keyboard shortcuts (?)" onClick={() => setHelp(true)}><Keyboard size={14} /></button>
        </div>
        <Timeline />
      </div>
      {help ? <ShortcutHelp onClose={() => setHelp(false)} /> : null}
      {regen ? <RegenerateModal onClose={() => setRegen(false)} /> : null}
    </div>
  );
}

function Playhead({fps}: {fps: number}) {
  const t = useEditor((s) => s.playhead);
  return <span className="tc">{tc(t, fps)}</span>;
}

function LeftPanel() {
  const {project, assets} = useEditor();
  const [tab, setTab] = useState<'media' | 'why'>('media');
  const cut = useEditor((s) => s.cut());
  if (!project) return null;
  const list = [...project.assetIds.map((id) => assets[id]).filter((a) => a && a.kind !== 'script'), ...Object.values(assets).filter((a) => a.tags.includes('library'))];
  return (
    <div className="ed-left">
      <div className="subtabs"><button className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>Media</button><button className={tab === 'why' ? 'on' : ''} onClick={() => setTab('why')}>Why this cut</button></div>
      {tab === 'media' ? (
        <div className="scroll col gap4" style={{padding: 8, flex: 1}}>
          <p className="muted" style={{fontSize: 11, margin: '2px 4px 4px'}}>Drag onto the timeline. <a href={`#/p/${project.id}/media`}>Import more</a></p>
          {list.map((a) => (
            <div key={a.id} className="asset mini" draggable onDragStart={(e) => { e.dataTransfer.setData('text/uve-asset', a.id); e.dataTransfer.effectAllowed = 'copy'; }}>
              <div className="thumb" style={{backgroundImage: a.thumbnailUrl ? `url(${a.thumbnailUrl})` : undefined, display: 'grid', placeItems: 'center', fontSize: 10, color: 'var(--muted)'}}>{!a.thumbnailUrl ? a.kind : null}</div>
              <div style={{minWidth: 0}}>
                <div className="ellipsis" style={{fontSize: 12, fontWeight: 600}}>{a.name}</div>
                <div className="muted mono" style={{fontSize: 10.5}}>{a.duration ? `${a.duration.toFixed(1)} s` : a.kind}{a.origin === 'generated' ? ' · original' : ''}</div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="scroll" style={{padding: 12, flex: 1, fontSize: 12.5}}>
          {cut ? (
            <>
              <div style={{fontWeight: 650}}>{cut.name}</div>
              <p className="muted mt8">{cut.description}</p>
              <ul className="rationale mt12">{cut.rationale.map((r, i) => <li key={i} style={{marginBottom: 6}}>{r}</li>)}</ul>
              {cut.recipeId ? <p className="mt12"><a href={`#/p/${project.id}/recipe`}>Inspect the recipe →</a></p> : null}
              <p className="muted mt12" style={{fontSize: 11.5}}>Every AI decision is adjustable. Items you change are marked “edited” and are never touched by regeneration.</p>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}

function RegenerateModal({onClose}: {onClose: () => void}) {
  const s = useEditor();
  const cut = s.cut()!;
  const [busy, setBusy] = useState(false);
  const [seed, setSeed] = useState(1);
  const range = s.range ?? [0, 3];
  const go = async () => {
    setBusy(true);
    try {
      if (s.dirty) await s.save();
      const r = await post(`/api/projects/${s.project!.id}/cuts/${cut.id}/regenerate`, {start: range[0], end: range[1], seed});
      const server = await get<Project>(`/api/projects/${s.project!.id}`);
      const fresh = server.cuts.find((c) => c.id === cut.id);
      if (fresh && r.changed) useEditor.getState().apply(() => fresh); // one undo step back to before
      toast(r.changed ? `Regenerated ${r.changed} item(s). ${r.notes.slice(0, 2).join(' ')}` : `Nothing to regenerate here. ${r.notes.join(' ')}`, r.changed ? 'ok' : 'info');
      setSeed(seed + 1);
      onClose();
    } catch (e) { toastError(e); }
    setBusy(false);
  };
  return (
    <Modal title="Regenerate a section" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={go}><RefreshCw size={13} /> {busy ? 'Working…' : 'Regenerate'}</button></>}>
      <p className="dim">Only AI-made shots and titles between <b className="mono">{tc(range[0])}</b> and <b className="mono">{tc(range[1])}</b> are replaced — with alternate takes of the same lines, or a different rhythm. Anything you edited or locked stays exactly as it is, and the rest of the timeline ripples to fit. You can undo it.</p>
      <div className="grid2 mt12">
        <div className="field"><label>Start (s)</label><input className="input mono" type="number" step={0.1} value={range[0].toFixed(2)} onChange={(e) => s.set({range: [Number(e.target.value), range[1]]})} /></div>
        <div className="field"><label>End (s)</label><input className="input mono" type="number" step={0.1} value={range[1].toFixed(2)} onChange={(e) => s.set({range: [range[0], Number(e.target.value)]})} /></div>
      </div>
      <p className="muted mt12" style={{fontSize: 11.5}}>Tip: press <kbd>I</kbd> and <kbd>O</kbd> on the timeline to mark the range.</p>
    </Modal>
  );
}

function ShortcutHelp({onClose}: {onClose: () => void}) {
  const rows: [string, string][] = [
    ['Space', 'Play / pause'], ['J / K / L', 'Back 2 s / pause / play'], ['← →', 'Step one frame (⇧ = 1 s)'], ['↑ ↓', 'Previous / next edit point'],
    ['S or ⌘B', 'Split at playhead'], ['⌫', 'Delete selection'], ['⇧⌫', 'Ripple delete'], ['⌘Z / ⇧⌘Z', 'Undo / redo'],
    ['R', 'Toggle ripple editing'], ['N', 'Toggle snapping'], ['+ / −', 'Zoom timeline'], ['I / O / X', 'Mark in / out / clear range'],
    ['T', 'Add title at playhead'], ['⌘A', 'Select all'], ['Esc', 'Clear selection'], ['⌘S', 'Save now'],
    ['Drag clip', 'Move (snaps to edges, playhead, beats)'], ['Drag edge', 'Trim (ripple-trims when Ripple is on)'], ['⇧ click', 'Add to selection'], ['Drop media', 'Insert at drop point'],
  ];
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} wide>
      <div className="help-grid">{rows.map(([k, v]) => <React.Fragment key={k}><kbd style={{justifySelf: 'start'}}>{k}</kbd><span className="dim">{v}</span></React.Fragment>)}</div>
    </Modal>
  );
}

export {navigate};
