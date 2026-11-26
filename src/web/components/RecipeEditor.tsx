import React, {useEffect, useState} from 'react';
import {Save, Copy, Trash2, Plus, Code2, ListChecks, ArrowRight} from 'lucide-react';
import {useFetch, post, put, del} from '../lib/api';
import {useEditor} from '../store/editor';
import {cx, navigate} from '../lib/util';
import {Field, Prov, Seg, toast, toastError} from './ui';
import type {Recipe, RecipeSection, SectionRole, TransitionKind, MotionKind} from '../../shared/types';
import {CAPTION_STYLES, LOOKS, TITLE_STYLES} from '../../shared/presets';
import {uid} from '../../shared/timeline';

const ROLE_COLOR: Record<string, string> = {hook: '#ffd43b', context: '#7dd3fc', point: '#a5b4fc', build: '#c4b5fd', 'pattern-interrupt': '#fdba74', payoff: '#86efac', cta: '#f9a8d4', ending: '#f9a8d4'};

export function RecipePanel() {
  const {project, patchProject} = useEditor();
  const {data: list, reload} = useFetch<Recipe[]>('/api/recipes');
  const [selId, setSelId] = useState<string | undefined>(project?.recipeId);
  const [draft, setDraft] = useState<Recipe | null>(null);
  const [json, setJson] = useState(false);
  const [jsonText, setJsonText] = useState('');
  useEffect(() => { if (!selId && list?.length) setSelId(project?.recipeId ?? list[0].id); }, [list]);
  useEffect(() => { const r = list?.find((x) => x.id === selId); setDraft(r ? structuredClone(r) : null); }, [selId, list]);
  useEffect(() => { if (draft) setJsonText(JSON.stringify(draft, null, 2)); }, [json]);
  if (!list) return <div className="muted">Loading recipes…</div>;
  const isPreset = draft?.id.startsWith('preset-');
  const upd = (fn: (r: Recipe) => void) => setDraft((d) => { if (!d) return d; const n = structuredClone(d); fn(n); return n; });
  const save = async () => {
    if (!draft) return;
    try {
      const body = json ? JSON.parse(jsonText) : draft;
      const r = isPreset ? await post<Recipe>('/api/recipes', body) : await put<Recipe>(`/api/recipes/${draft.id}`, body);
      toast(isPreset ? 'Saved as your own recipe' : 'Recipe saved', 'ok');
      await reload();
      setSelId(r.id);
    } catch (e) { toastError(e); }
  };
  const total = draft ? draft.sections.reduce((s, x) => s + (x.durationRange[0] + x.durationRange[1]) / 2, 0) : 0;
  return (
    <div style={{display: 'grid', gridTemplateColumns: '280px 1fr', gap: 20}}>
      <div className="col gap8">
        <h4>Recipes</h4>
        {list.map((r) => (
          <div key={r.id} className="card tight hover" style={{cursor: 'pointer', borderColor: r.id === selId ? 'rgba(255,212,59,.5)' : undefined}} onClick={() => setSelId(r.id)}>
            <div className="row between"><span className="ellipsis" style={{fontWeight: 600}}>{r.name}</span>{project?.recipeId === r.id ? <span className="pill accent">In use</span> : null}</div>
            <div className="row between mt8"><Prov p={r.provenance} /><span className="muted" style={{fontSize: 11}}>{r.sections.length} sections</span></div>
          </div>
        ))}
        <p className="muted" style={{fontSize: 11.5}}>Create recipes from a reference (Analyze) or from Trend Lab patterns. Presets are read-only — saving makes your own copy.</p>
      </div>
      {draft ? (
        <div className="col gap16" style={{minWidth: 0}}>
          <div className="row between">
            <div className="grow">
              <input className="input" style={{fontSize: 18, fontWeight: 700, height: 40, fontFamily: 'var(--display)'}} value={draft.name} onChange={(e) => upd((r) => { r.name = e.target.value; })} />
              <div className="row mt8 wrap"><Prov p={draft.provenance} /><span className="muted" style={{fontSize: 12}}>{draft.provenance.detail}</span></div>
            </div>
            <div className="row">
              <button className={cx('btn sm', json && 'on')} onClick={() => setJson(!json)}>{json ? <ListChecks size={13} /> : <Code2 size={13} />} {json ? 'Form' : 'JSON'}</button>
              {!isPreset ? <button className="btn sm ghost danger" onClick={async () => { if (confirm('Delete this recipe?')) { await del(`/api/recipes/${draft.id}`); await reload(); setSelId(undefined); } }}><Trash2 size={13} /></button> : null}
              <button className="btn sm" onClick={save}>{isPreset ? <Copy size={13} /> : <Save size={13} />} {isPreset ? 'Save as mine' : 'Save'}</button>
              <button className="btn sm primary" onClick={() => { patchProject((p) => ({...p, recipeId: draft.id})); toast('Recipe set for this project', 'ok'); }}>Use in project</button>
              <button className="btn sm" onClick={() => { patchProject((p) => ({...p, recipeId: draft.id})); navigate(`#/p/${project!.id}/cuts`); }}>Generate <ArrowRight size={13} /></button>
            </div>
          </div>
          {draft.sources.length ? <div className="muted" style={{fontSize: 12}}>Sources: {draft.sources.map((s) => `${s.name} (${s.kind})`).join(' · ')}. {draft.notes}</div> : null}
          {json ? (
            <textarea className="input mono" rows={30} value={jsonText} onChange={(e) => setJsonText(e.target.value)} spellCheck={false} />
          ) : (
            <>
              <div className="card">
                <div className="row between"><h3>Structure</h3><span className="muted mono">≈ {total.toFixed(0)} s · format {draft.format.aspect} · {draft.format.durationRange[0]}–{draft.format.durationRange[1]} s</span></div>
                <div className="sec-bar mt12">
                  {draft.sections.map((s) => <div key={s.id} style={{flex: (s.durationRange[0] + s.durationRange[1]) / 2, background: ROLE_COLOR[s.role] ?? '#999'}} title={s.guidance}>{s.label}</div>)}
                </div>
                <div className="mt12">
                  <div className="sec-row muted" style={{background: 'transparent', border: 0, fontSize: 11, padding: '0 8px'}}><span /><span>Role / label</span><span>Guidance</span><span>Duration (s)</span><span>Shot length (s)</span><span>Motion · transition</span><span /></div>
                  {draft.sections.map((s, i) => <SectionRow key={s.id} s={s} onChange={(fn) => upd((r) => fn(r.sections[i]))} onDelete={() => upd((r) => { r.sections.splice(i, 1); })} index={i} />)}
                  <button className="btn sm mt8" onClick={() => upd((r) => { r.sections.push({id: uid('sec'), role: 'point', label: 'New section', durationRange: [3, 6], shotLengthRange: [1.5, 3], guidance: '', broll: false, captions: true, motion: 'punch-in', transitionIn: 'cut'}); })}><Plus size={13} /> Section</button>
                </div>
              </div>
              <div className="grid2">
                <div className="card col gap12">
                  <h3>Hook</h3>
                  <div className="grid2">
                    <Field label="Visual opening"><select className="select" value={draft.hook.visual} onChange={(e) => upd((r) => { r.hook.visual = e.target.value as Recipe['hook']['visual']; })}>{['cold-open', 'face-close-up', 'text-card', 'result-first', 'question', 'action'].map((v) => <option key={v}>{v}</option>)}</select></Field>
                    <Field label="First cut by (s)"><input className="input" type="number" step={0.1} value={draft.hook.firstCutBy} onChange={(e) => upd((r) => { r.hook.firstCutBy = Number(e.target.value); })} /></Field>
                  </div>
                  <label className="row"><input type="checkbox" checked={draft.hook.textOnScreen} onChange={(e) => upd((r) => { r.hook.textOnScreen = e.target.checked; })} /> On-screen hook title</label>
                  <Field label="Spoken pattern"><textarea className="input" rows={2} value={draft.hook.spokenPattern} onChange={(e) => upd((r) => { r.hook.spokenPattern = e.target.value; })} /></Field>
                </div>
                <div className="card col gap12">
                  <h3>Captions & type</h3>
                  <div className="grid2">
                    <Field label="Caption style"><select className="select" value={draft.captions.style} onChange={(e) => upd((r) => { r.captions.style = e.target.value as Recipe['captions']['style']; })}>{Object.entries(CAPTION_STYLES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
                    <Field label="Title style"><select className="select" value={draft.typography.titleStyle} onChange={(e) => upd((r) => { r.typography.titleStyle = e.target.value as Recipe['typography']['titleStyle']; })}>{Object.entries(TITLE_STYLES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
                    <Field label="Words per caption"><input className="input" type="number" min={1} max={12} value={draft.captions.maxWords} onChange={(e) => upd((r) => { r.captions.maxWords = Number(e.target.value); })} /></Field>
                    <Field label="Position"><select className="select" value={draft.captions.position} onChange={(e) => upd((r) => { r.captions.position = e.target.value as Recipe['captions']['position']; })}><option value="upper">Upper</option><option value="center">Center</option><option value="lower">Lower</option></select></Field>
                  </div>
                  <label className="row"><input type="checkbox" checked={draft.captions.enabled} onChange={(e) => upd((r) => { r.captions.enabled = e.target.checked; })} /> Captions enabled</label>
                </div>
                <div className="card col gap12">
                  <h3>Pacing</h3>
                  <div className="grid2">
                    <Field label="Target shot length (s)"><input className="input" type="number" step={0.1} value={draft.pacing.targetShotLen} onChange={(e) => upd((r) => { r.pacing.targetShotLen = Number(e.target.value); })} /></Field>
                    <Field label="Cut pauses longer than (s)"><input className="input" type="number" step={0.05} value={draft.pacing.removeSilencesOver} onChange={(e) => upd((r) => { r.pacing.removeSilencesOver = Number(e.target.value); })} /></Field>
                  </div>
                  <label className="row"><input type="checkbox" checked={draft.pacing.jumpCutPunchIn} onChange={(e) => upd((r) => { r.pacing.jumpCutPunchIn = e.target.checked; })} /> Hide jump cuts with alternating punch-ins</label>
                  <label className="row"><input type="checkbox" checked={draft.pacing.removeFillers} onChange={(e) => upd((r) => { r.pacing.removeFillers = e.target.checked; })} /> Remove filler words (um, uh)</label>
                </div>
                <div className="card col gap12">
                  <h3>Sound & colour</h3>
                  <div className="grid2">
                    <Field label="Music mood"><select className="select" value={draft.audio.music ? draft.audio.musicMood : 'none'} onChange={(e) => upd((r) => { r.audio.music = e.target.value !== 'none'; if (e.target.value !== 'none') r.audio.musicMood = e.target.value as Recipe['audio']['musicMood']; })}>{['none', 'calm-pulse', 'warm-lofi', 'driving', 'tension'].map((v) => <option key={v}>{v}</option>)}</select></Field>
                    <Field label="Music level (dB)"><input className="input" type="number" value={draft.audio.musicLevelDb} onChange={(e) => upd((r) => { r.audio.musicLevelDb = Number(e.target.value); })} /></Field>
                    <Field label="Sound effects"><select className="select" value={draft.audio.sfx} onChange={(e) => upd((r) => { r.audio.sfx = e.target.value as Recipe['audio']['sfx']; })}><option value="none">None</option><option value="sparse">Sparse</option><option value="section-changes">On section changes</option></select></Field>
                    <Field label="Look"><select className="select" value={draft.color.look} onChange={(e) => upd((r) => { r.color.look = e.target.value as Recipe['color']['look']; })}>{Object.entries(LOOKS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
                  </div>
                  <label className="row"><input type="checkbox" checked={draft.audio.duckUnderVoice} onChange={(e) => upd((r) => { r.audio.duckUnderVoice = e.target.checked; })} /> Duck music under voice · master to {draft.audio.loudnessTarget} LUFS</label>
                </div>
                <div className="card col gap12" style={{gridColumn: '1/-1'}}>
                  <h3>Ending</h3>
                  <div className="grid3">
                    <Field label="Type"><Seg value={draft.ending.type} onChange={(v) => upd((r) => { r.ending.type = v; })} small options={['cta-card', 'loop', 'question', 'payoff-hold', 'none'].map((v) => ({value: v as Recipe['ending']['type'], label: v}))} /></Field>
                    <Field label="CTA text (empty = brief’s CTA)"><input className="input" value={draft.ending.ctaText} onChange={(e) => upd((r) => { r.ending.ctaText = e.target.value; })} /></Field>
                    <Field label="Hold (s)"><input className="input" type="number" step={0.1} value={draft.ending.holdSec} onChange={(e) => upd((r) => { r.ending.holdSec = Number(e.target.value); })} /></Field>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function SectionRow({s, onChange, onDelete, index}: {s: RecipeSection; onChange: (fn: (s: RecipeSection) => void) => void; onDelete: () => void; index: number}) {
  const range = (v: [number, number], set: (r: [number, number]) => void) => (
    <div className="row gap4"><input className="input sm mono" type="number" step={0.1} value={v[0]} onChange={(e) => set([Number(e.target.value), v[1]])} /><input className="input sm mono" type="number" step={0.1} value={v[1]} onChange={(e) => set([v[0], Number(e.target.value)])} /></div>
  );
  return (
    <div className="sec-row">
      <span style={{width: 18, height: 18, borderRadius: 5, background: ROLE_COLOR[s.role], display: 'grid', placeItems: 'center', fontSize: 10, color: '#111', fontWeight: 700}}>{index + 1}</span>
      <div className="col gap4">
        <select className="select sm" value={s.role} onChange={(e) => onChange((x) => { x.role = e.target.value as SectionRole; })}>{['hook', 'context', 'point', 'build', 'pattern-interrupt', 'payoff', 'cta', 'ending'].map((r) => <option key={r}>{r}</option>)}</select>
        <input className="input sm" value={s.label} onChange={(e) => onChange((x) => { x.label = e.target.value; })} />
      </div>
      <textarea className="input" rows={2} style={{fontSize: 12}} value={s.guidance} onChange={(e) => onChange((x) => { x.guidance = e.target.value; })} />
      {range(s.durationRange, (r) => onChange((x) => { x.durationRange = r; }))}
      {range(s.shotLengthRange, (r) => onChange((x) => { x.shotLengthRange = r; }))}
      <div className="col gap4">
        <select className="select sm" value={s.motion} onChange={(e) => onChange((x) => { x.motion = e.target.value as MotionKind; })}>{['static', 'punch-in', 'slow-push', 'dynamic'].map((r) => <option key={r}>{r}</option>)}</select>
        <select className="select sm" value={s.transitionIn} onChange={(e) => onChange((x) => { x.transitionIn = e.target.value as TransitionKind; })}>{['cut', 'crossfade', 'dip-to-black', 'dip-to-white', 'push'].map((r) => <option key={r}>{r}</option>)}</select>
      </div>
      <button className="btn icon sm ghost danger" onClick={onDelete}><Trash2 size={12} /></button>
    </div>
  );
}
