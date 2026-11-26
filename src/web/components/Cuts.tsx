import React, {useEffect, useRef, useState} from 'react';
import {Sparkles, Scissors, Copy, Trash2, Columns2, Play, Pause, FlaskConical, RectangleVertical, Square, RectangleHorizontal, Loader2} from 'lucide-react';
import type {PlayerRef} from '@remotion/player';
import {useEditor} from '../store/editor';
import {post, useFetch, waitJob} from '../lib/api';
import {cx, navigate, secs} from '../lib/util';
import {Prov, Progress, toast, toastError} from './ui';
import {PreviewPlayer, usePreviewInput} from './Preview';
import type {Aspect, Cut, Recipe} from '../../shared/types';
import {cutDuration, mainVideoTrack, uid} from '../../shared/timeline';
import {CAPTION_STYLES, LOOKS} from '../../shared/presets';

const STRATS: {id: string; name: string; desc: string}[] = [
  {id: 'hook-first', name: 'Cold Open', desc: 'Strongest line first, then the story.'},
  {id: 'story', name: 'Story Arc', desc: 'Best takes in natural order.'},
  {id: 'tight', name: 'Rapid Fire', desc: 'Only the best lines, no air.'},
  {id: 'recipe', name: 'Recipe Match', desc: 'Follows the selected recipe.'},
  {id: 'explainer', name: 'Explainer', desc: 'Chapters + recap for teaching.'},
  {id: 'highlights', name: 'Highlight Reel', desc: 'Peak moments on the beat.'},
  {id: 'clips', name: 'Repurposed Clips', desc: 'Best 20–45 s passages of long footage.'},
];

export function CutsView() {
  const {project, patchProject, refresh} = useEditor();
  const {data: recipes} = useFetch<Recipe[]>('/api/recipes');
  const [strategies, setStrategies] = useState<string[]>([]);
  const [recipeId, setRecipeId] = useState<string>('');
  const [aspect, setAspect] = useState<Aspect | ''>('');
  const [job, setJob] = useState<any>(null);
  const [compare, setCompare] = useState<string[]>([]);
  useEffect(() => { setRecipeId(project?.recipeId ?? ''); }, [project?.recipeId]);
  if (!project) return null;
  const run = async () => {
    try {
      const j = await post('/api/projects/' + project.id + '/generate', {strategies: strategies.length ? strategies : undefined, recipeId: recipeId || undefined, aspect: aspect || undefined});
      setJob(j);
      const done = await waitJob(j.id);
      setJob(null);
      await refresh();
      toast(`Created ${done.result.cutIds.length} cuts (${done.result.creative === 'claude' ? 'Claude' : 'heuristic engine'})`, 'ok');
    } catch (e) { setJob(null); toastError(e); }
  };
  const ready = project.assetIds.length > 0;
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 1400}}>
      <div className="card">
        <div className="row between">
          <div>
            <h2>First cuts</h2>
            <p className="dim mt8">Each strategy produces a genuinely different edit from your footage — choose some, or let the brief decide. Everything stays editable.</p>
          </div>
          <div className="row">
            <select className="select" style={{width: 240}} value={recipeId} onChange={(e) => setRecipeId(e.target.value)}>
              <option value="">No recipe</option>
              {(recipes ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <select className="select" style={{width: 130}} value={aspect} onChange={(e) => setAspect(e.target.value as Aspect)}>
              <option value="">Aspect: brief</option><option value="9:16">9:16</option><option value="1:1">1:1</option><option value="4:5">4:5</option><option value="16:9">16:9</option>
            </select>
            <button className="btn primary" disabled={!ready || !!job} onClick={run}>{job ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />} {job ? 'Generating…' : 'Generate cuts'}</button>
          </div>
        </div>
        <div className="row wrap mt16" style={{gap: 8}}>
          {STRATS.map((s) => {
            const on = strategies.includes(s.id);
            return (
              <div key={s.id} className={cx('strategy', on && 'on')} style={{width: 180}} onClick={() => setStrategies(on ? strategies.filter((x) => x !== s.id) : [...strategies, s.id])}>
                <div style={{fontWeight: 650}}>{s.name}</div><div className="muted" style={{fontSize: 11.5}}>{s.desc}</div>
              </div>
            );
          })}
        </div>
        <p className="muted mt12" style={{fontSize: 11.5}}>{strategies.length ? `${strategies.length} selected.` : 'None selected — strategies are chosen from your brief’s content type.'} {!ready ? 'Import footage first.' : ''}</p>
        {job ? <div className="mt8"><Progress value={job.progress ?? 0.1} /></div> : null}
      </div>

      <div className="row between mt24">
        <h3>{project.cuts.length} cut{project.cuts.length === 1 ? '' : 's'}</h3>
        <div className="row">
          {compare.length >= 2 ? <span className="muted" style={{fontSize: 12}}>Comparing {compare.length}</span> : <span className="muted" style={{fontSize: 12}}>Tick up to 3 cuts to compare side by side</span>}
          {compare.length ? <button className="btn sm ghost" onClick={() => setCompare([])}>Clear</button> : null}
        </div>
      </div>
      {compare.length >= 2 ? <Compare ids={compare} /> : null}
      <div className="cuts mt16">
        {project.cuts.map((c) => <CutCard key={c.id} cut={c} active={c.id === (project.activeCutId ?? project.cuts[0]?.id)} compared={compare.includes(c.id)} onCompare={() => setCompare(compare.includes(c.id) ? compare.filter((x) => x !== c.id) : [...compare, c.id].slice(-3))} />)}
      </div>
      {!project.cuts.length ? <div className="empty mt16">No cuts yet. Generate first cuts above.</div> : null}
      {project.variantTests.length ? <VariantTests /> : null}
    </div></div>
  );
}

function stats(c: Cut) {
  const v = mainVideoTrack(c);
  const shots = v?.items.length ?? 0;
  const d = cutDuration(c, false);
  return {d, shots, avg: shots ? d / shots : 0};
}

function CutCard({cut, active, compared, onCompare}: {cut: Cut; active: boolean; compared: boolean; onCompare: () => void}) {
  const {assets, transcripts, project, patchProject, setActiveCut, refresh} = useEditor();
  const input = usePreviewInput(cut, assets, transcripts, {placeholders: false});
  const s = stats(cut);
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (label: string, fn: () => Promise<unknown>) => { setBusy(label); try { await fn(); await refresh(); } catch (e) { toastError(e); } setBusy(null); };
  return (
    <div className={cx('cutcard', active && 'active')}>
      <div className="stage">{input ? <PreviewPlayer input={input} maxHeight={360} maxWidth={330} controls /> : null}</div>
      <div className="body">
        <div className="row between">
          <input className="input" style={{height: 28, fontWeight: 650, background: 'transparent', border: '1px solid transparent', padding: '0 4px'}} value={cut.name} onChange={(e) => patchProject((p) => ({...p, cuts: p.cuts.map((x) => (x.id === cut.id ? {...x, name: e.target.value} : x))}))} />
          <label className="row" title="Compare"><input type="checkbox" checked={compared} onChange={onCompare} /><Columns2 size={13} className="muted" /></label>
        </div>
        <div className="row wrap" style={{gap: 6}}>
          <Prov p={cut.provenance} />
          <span className="pill">{secs(s.d)}</span><span className="pill">{s.shots} shots · {s.avg.toFixed(1)} s avg</span>
          <span className="pill">{cut.settings.aspect}</span><span className="pill">{CAPTION_STYLES[cut.captions.style.preset]?.label}</span><span className="pill">{LOOKS[cut.look]?.label}</span>
          {cut.variantOf ? <span className="pill accent">Hook variant</span> : null}
        </div>
        <ul className="rationale">{cut.rationale.slice(0, 4).map((r, i) => <li key={i}>{r}</li>)}</ul>
        <div className="grow" />
        <div className="row wrap">
          <button className="btn sm primary" onClick={() => { setActiveCut(cut.id); navigate(`#/p/${project!.id}/edit`); }}><Scissors size={13} /> Edit</button>
          <button className="btn sm" title="Duplicate" onClick={() => patchProject((p) => ({...p, cuts: [...p.cuts, {...structuredClone(cut), id: uid('cut'), name: `${cut.name} (copy)`, provenance: {source: 'human', detail: `Duplicated from ${cut.name}`}, createdAt: new Date().toISOString()}]}))}><Copy size={13} /></button>
          <button className="btn sm" disabled={!!busy} title="Three versions with different opening hooks for A/B testing" onClick={() => act('variants', () => post(`/api/projects/${project!.id}/cuts/${cut.id}/variants`, {count: 3}).then((r) => toast(`Created ${r.cutIds.length} hook variants`, 'ok')))}><FlaskConical size={13} /> Hook test</button>
          <div className="seg sm" title="Reframe into another aspect ratio (new cut)">
            {(['9:16', '1:1', '16:9'] as Aspect[]).filter((a) => a !== cut.settings.aspect).map((a) => (
              <button key={a} disabled={!!busy} onClick={() => act('reframe', () => post(`/api/projects/${project!.id}/cuts/${cut.id}/reframe`, {aspect: a}).then(() => toast(`Reframed to ${a}`, 'ok')))}>
                {a === '9:16' ? <RectangleVertical size={12} /> : a === '1:1' ? <Square size={12} /> : <RectangleHorizontal size={12} />} {a}
              </button>
            ))}
          </div>
          <div className="grow" />
          <button className="btn sm ghost danger" title="Delete cut" onClick={() => { if (confirm(`Delete “${cut.name}”?`)) patchProject((p) => ({...p, cuts: p.cuts.filter((x) => x.id !== cut.id), activeCutId: p.activeCutId === cut.id ? p.cuts.find((x) => x.id !== cut.id)?.id : p.activeCutId})); }}><Trash2 size={13} /></button>
        </div>
        {busy ? <span className="muted" style={{fontSize: 12}}><Loader2 size={12} className="spin" /> {busy}…</span> : null}
      </div>
    </div>
  );
}

function Compare({ids}: {ids: string[]}) {
  const {project, assets, transcripts} = useEditor();
  const refs = useRef<(PlayerRef | null)[]>([]);
  const [playing, setPlaying] = useState(false);
  const cuts = ids.map((id) => project!.cuts.find((c) => c.id === id)).filter(Boolean) as Cut[];
  return (
    <div className="card mt12">
      <div className="row between">
        <h3>Side-by-side</h3>
        <button className="btn sm primary" onClick={() => {
          refs.current.forEach((r) => { if (!r) return; if (playing) r.pause(); else { r.seekTo(0); r.play(); } });
          setPlaying(!playing);
        }}>{playing ? <Pause size={13} /> : <Play size={13} />} {playing ? 'Pause all' : 'Play all from start'}</button>
      </div>
      <div className="row mt12" style={{justifyContent: 'center', gap: 24, alignItems: 'flex-start'}}>
        {cuts.map((c, i) => <CompareCol key={c.id} cut={c} setRef={(r) => (refs.current[i] = r)} assets={assets} transcripts={transcripts} />)}
      </div>
    </div>
  );
}

function CompareCol({cut, setRef, assets, transcripts}: {cut: Cut; setRef: (r: PlayerRef | null) => void; assets: any; transcripts: any}) {
  const input = usePreviewInput(cut, assets, transcripts, {placeholders: false});
  const s = stats(cut);
  const hook = cut.tracks.flatMap((t) => t.items).find((i) => i.type === 'text' && i.template === 'title') as {text: string} | undefined;
  return (
    <div className="col" style={{alignItems: 'center', maxWidth: 300}}>
      {input ? <PreviewPlayer ref={setRef} input={input} maxHeight={440} maxWidth={300} /> : null}
      <div style={{fontWeight: 650}}>{cut.name}</div>
      <div className="muted mono">{secs(s.d)} · {s.shots} shots · {s.avg.toFixed(1)} s avg</div>
      {hook ? <div className="dim" style={{fontSize: 12, textAlign: 'center'}}>Hook: “{hook.text}”</div> : null}
    </div>
  );
}

function VariantTests() {
  const {project, patchProject} = useEditor();
  return (
    <div className="card mt24">
      <h3>Hook tests</h3>
      <p className="dim mt8" style={{fontSize: 12.5}}>Export each variant, post them (or test them with different audiences), then record what you measured. Results show here and in the Trend Lab. Small samples are noisy — treat differences as signals, not proof.</p>
      {project!.variantTests.map((vt) => (
        <div key={vt.id} className="mt12">
          <div style={{fontWeight: 650}}>{vt.name} <span className="muted" style={{fontWeight: 400}}>— {vt.hypothesis}</span></div>
          <table className="t mt8">
            <thead><tr><th>Variant</th><th>Hook</th><th>Views</th><th>Avg % viewed</th><th>Shares</th><th>Saves</th></tr></thead>
            <tbody>
              {vt.cutIds.map((cid) => {
                const c = project!.cuts.find((x) => x.id === cid);
                const hook = c?.tracks.flatMap((t) => t.items).find((i) => i.type === 'text' && i.template === 'title') as {text: string} | undefined;
                const m = vt.results[cid]?.metrics ?? {};
                const setM = (k: string, v: string) => patchProject((p) => ({...p, variantTests: p.variantTests.map((x) => (x.id === vt.id ? {...x, results: {...x.results, [cid]: {...x.results[cid], source: 'manual', metrics: {...(x.results[cid]?.metrics ?? {}), [k]: Number(v)}}}} : x))}));
                return (
                  <tr key={cid}>
                    <td>{c?.name ?? '(deleted)'}</td><td className="dim">{hook?.text ?? '—'}</td>
                    {['views', 'averageViewPercentage', 'shares', 'saved'].map((k) => <td key={k}><input className="input sm mono" style={{width: 90}} type="number" value={m[k] ?? ''} onChange={(e) => setM(k, e.target.value)} /></td>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
