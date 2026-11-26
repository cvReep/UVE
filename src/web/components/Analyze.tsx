import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Wand2, Eye, Lightbulb, Play, Pause, Link as LinkIcon} from 'lucide-react';
import {useFetch, post, patch, useEvents} from '../lib/api';
import {cx, tc, dur, navigate} from '../lib/util';
import {toast, toastError, Prov, Field} from './ui';
import {Dropzone} from './Workspace';
import type {Asset, Breakdown, InsightCategory, RawAnalysis} from '../../shared/types';

const CAT_LABEL: Record<InsightCategory, string> = {
  cuts: 'Cuts', pacing: 'Pacing', 'hook-visual': 'Visual hook', 'hook-spoken': 'Spoken hook', captions: 'Captions', typography: 'Typography', framing: 'Framing',
  color: 'Colour', 'sound-effects': 'Sound effects', music: 'Music', motion: 'Motion', transitions: 'Transitions', 'b-roll': 'B-roll', 'pattern-interrupt': 'Pattern interrupts',
  cta: 'Call to action', structure: 'Structure', audio: 'Audio',
};

export function ReferenceBreakdown({assetId, projectId}: {assetId: string; projectId?: string}) {
  const {data: asset, reload: reloadAsset} = useFetch<Asset>(`/api/assets/${assetId}`);
  const {data: bd, reload, error} = useFetch<Breakdown>(asset?.analysis.state === 'done' ? `/api/assets/${assetId}/breakdown` : null, [asset?.analysis.state]);
  const {data: raw} = useFetch<RawAnalysis>(asset?.analysis.state === 'done' ? `/api/assets/${assetId}/analysis` : null, [asset?.analysis.state]);
  useEvents((t, p) => { if (t === 'asset' && p?.id === assetId) { void reloadAsset(); void reload(); } });
  const video = useRef<HTMLVideoElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [cat, setCat] = useState<string>('all');
  const [kind, setKind] = useState<'all' | 'observation' | 'inference'>('all');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let raf = 0;
    const tick = () => { setT(v.currentTime); raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [asset?.id]);

  if (!asset) return <div className="muted">Loading…</div>;
  if (asset.tags.includes('url-reference') && !asset.file) return <div className="empty">This reference is saved as a link with official metadata. Attach a file you have rights to analyze (Media tab) to get a frame-by-frame breakdown.</div>;
  if (asset.analysis.state !== 'done') return <div className="empty">{asset.analysis.state === 'error' ? `Analysis failed: ${asset.analysis.error}` : 'Analyzing… shots, faces, on-screen text, audio and speech. This takes about a third of the video’s length.'}</div>;
  if (!bd || !raw) return <div className="muted">{error ?? 'Loading breakdown…'}</div>;

  const D = bd.stats.duration;
  const seek = (s: number) => { if (video.current) { video.current.currentTime = s; setT(s); } };
  const pct = (s: number) => `${(s / D) * 100}%`;
  const cats = [...new Set(bd.insights.map((i) => i.category))];
  const shown = bd.insights.filter((i) => (cat === 'all' || i.category === cat) && (kind === 'all' || i.kind === kind));
  const activeInsights = new Set(bd.insights.filter((i) => i.time && t >= i.time[0] && t <= i.time[1] + 0.3).map((i) => i.id));
  const rms = raw.audio?.rmsDb ?? [];
  const ocrSegs = raw.shots.filter((s) => s.text?.length).map((s) => ({start: s.start, end: s.end, text: [...new Set(s.text.map((x) => x.text))].sort((a, b) => b.length - a.length)[0]}));
  const maxCuts = Math.max(1, ...bd.pacing.map((p) => p.cuts));

  const makeRecipe = async () => {
    setCreating(true);
    try {
      const r = await post(`/api/recipes/from-reference/${assetId}`, {projectId});
      toast(`Recipe “${r.name}” created`, 'ok');
      if (projectId) navigate(`#/p/${projectId}/recipe`);
    } catch (e) { toastError(e); }
    setCreating(false);
  };

  return (
    <div className="ref-layout">
      <div className="col gap12" style={{minWidth: 0}}>
        <div className="card tight" style={{padding: 0, overflow: 'hidden', background: '#050506'}}>
          <video ref={video} src={asset.proxyUrl ?? asset.url} style={{width: '100%', maxHeight: 460, display: 'block', background: '#000'}} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onClick={(e) => { const v = e.currentTarget; v.paused ? void v.play() : v.pause(); }} />
          <div className="transport">
            <button className="btn icon sm ghost" onClick={() => { const v = video.current!; v.paused ? void v.play() : v.pause(); }}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
            <span className="tc">{tc(t, raw.fps || 30)}</span><span className="tc small">/ {tc(D, raw.fps || 30)}</span>
            <div className="grow" />
            {asset.sourceUrl ? <a className="btn sm ghost" href={asset.sourceUrl} target="_blank" rel="noreferrer"><LinkIcon size={12} /> Source</a> : null}
          </div>
        </div>
        <div className="card">
          <div className="row between"><h3 className="ellipsis">{asset.name}</h3><Prov p={{source: 'reference', detail: asset.license}} /></div>
          <p className="dim mt8">{bd.summary}</p>
          <div className="stats mt12">
            <Stat k="Shots" v={bd.stats.shotCount} />
            <Stat k="Avg shot" v={bd.stats.avgShotLen.toFixed(2)} u="s" />
            <Stat k="Cuts / min" v={bd.stats.cutsPerMinute} />
            <Stat k="First cut" v={bd.stats.firstCutAt !== null ? bd.stats.firstCutAt.toFixed(1) : '—'} u={bd.stats.firstCutAt !== null ? 's' : ''} />
            <Stat k="Text on screen" v={Math.round(bd.stats.textOnScreenPct * 100)} u="%" />
            <Stat k="Faces on screen" v={Math.round(bd.stats.faceOnScreenPct * 100)} u="%" />
            <Stat k="Loudness" v={bd.stats.lufs ?? '—'} u={bd.stats.lufs !== null ? 'LUFS' : ''} />
            <Stat k={bd.stats.tempo ? 'Tempo' : 'Speech'} v={bd.stats.tempo ? Math.round(bd.stats.tempo) : bd.stats.wordsPerMinute ?? '—'} u={bd.stats.tempo ? 'BPM' : bd.stats.wordsPerMinute ? 'wpm' : ''} />
          </div>
          <div className="row mt16">
            <button className="btn primary" onClick={makeRecipe} disabled={creating}><Wand2 size={14} /> {creating ? 'Creating…' : 'Create edit recipe'}</button>
            <span className="muted" style={{fontSize: 12}}>Captures structure & craft — never the reference’s footage, music or graphics.</span>
          </div>
          <div className="muted mt12" style={{fontSize: 11}}>Engines: {Object.values(raw.engines).join(' · ')}</div>
        </div>
      </div>

      <div className="col gap12" style={{minWidth: 0}}>
        <div className="lanes" onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          const x = e.clientX - r.left - 92;
          if (x >= 0) seek((x / (r.width - 104)) * D);
        }}>
          <div className="lane"><span className="ln">Beats</span>
            {bd.beats.map((b) => <div key={b.id} className={cx('beat', b.role)} style={{left: pct(b.start), width: pct(Math.max(0.3, b.end - b.start))}} title={`${b.label} ${tc(b.start)}–${tc(b.end)}`}>{b.label}</div>)}
          </div>
          <div className="lane shots"><span className="ln">Shots</span>
            {raw.shots.map((s) => <div key={s.index} className="shot" style={{left: pct(s.start), width: pct(s.end - s.start), backgroundImage: s.thumbUrl ? `url(${s.thumbUrl})` : undefined}} title={`Shot ${s.index + 1} · ${tc(s.start)} · ${(s.end - s.start).toFixed(2)} s · ${s.transitionIn} · ${s.framing} · ${s.cameraMotion}`} />)}
          </div>
          <div className="lane"><span className="ln">Pacing</span>
            {bd.pacing.map((p) => <div key={p.t} style={{position: 'absolute', left: pct(p.t), width: `calc(${pct(Math.min(5, D - p.t))} - 2px)`, bottom: 0, height: `${(p.cuts / maxCuts) * 100}%`, background: 'rgba(165,180,252,.55)', borderRadius: '3px 3px 0 0'}} title={`${p.cuts} cuts in ${p.t}–${p.t + 5} s`} />)}
          </div>
          <div className="lane"><span className="ln">On-screen text</span>
            {ocrSegs.map((s, i) => <div key={i} className="ocr" style={{left: pct(s.start), width: pct(s.end - s.start)}} title={s.text}>{s.text}</div>)}
          </div>
          {raw.transcript?.words.length ? (
            <div className="lane"><span className="ln">Speech</span>
              {raw.transcript.segments.map((s, i) => <div key={i} className="ocr" style={{left: pct(s.start), width: pct(s.end - s.start), background: 'rgba(125,211,252,.14)', borderColor: 'rgba(125,211,252,.4)', color: '#bae6fd'}} title={s.text}>{s.text}</div>)}
            </div>
          ) : null}
          <div className="lane" style={{height: 44}}><span className="ln">Audio</span>
            <svg viewBox={`0 0 ${rms.length} 60`} preserveAspectRatio="none" style={{position: 'absolute', inset: 0, width: '100%', height: '100%'}}>
              <path d={`M0,60 ${rms.map((v, i) => `L${i},${60 - Math.max(0, Math.min(60, (v + 60)))}`).join(' ')} L${rms.length},60 Z`} fill="rgba(255,212,59,.22)" stroke="rgba(255,212,59,.6)" strokeWidth={0.5} vectorEffect="non-scaling-stroke" />
            </svg>
            {bd.stats.tempo ? raw.audio?.beats.filter((_, i) => i % 2 === 0).map((b, i) => <div key={i} className="tick" style={{left: pct(b)}} />) : null}
            {raw.audio?.musicChanges.map((m, i) => <div key={`m${i}`} className="tick mc" style={{left: pct(m)}} title={`Music change ${tc(m)}`} />)}
            {raw.audio?.hits.map((m, i) => <div key={`h${i}`} className="tick hit" style={{left: pct(m)}} title={`Transient hit ${tc(m)}`} />)}
          </div>
          <div className="playhead-v" style={{left: `calc(92px + (100% - 104px) * ${t / D})`}} />
        </div>
        <div className="row between wrap">
          <div className="chips">
            <button className={cx('chip', cat === 'all' && 'on')} onClick={() => setCat('all')}>All</button>
            {cats.map((c) => <button key={c} className={cx('chip', cat === c && 'on')} onClick={() => setCat(c)}>{CAT_LABEL[c]}</button>)}
          </div>
          <div className="seg sm">
            <button className={kind === 'all' ? 'on' : ''} onClick={() => setKind('all')}>Both</button>
            <button className={kind === 'observation' ? 'on' : ''} onClick={() => setKind('observation')}><Eye size={11} /> Observed</button>
            <button className={kind === 'inference' ? 'on' : ''} onClick={() => setKind('inference')}><Lightbulb size={11} /> Inferred</button>
          </div>
        </div>
        <div>
          {shown.map((i) => (
            <div key={i.id} className={cx('insight', i.kind)} style={activeInsights.has(i.id) ? {borderColor: 'rgba(255,212,59,.6)'} : undefined}>
              <span className={cx('pill', i.kind === 'observation' ? 'obs' : 'inf')}>{i.kind === 'observation' ? <Eye size={11} /> : <Lightbulb size={11} />}{i.kind === 'observation' ? 'Observed' : 'Inference'}</span>
              <div>
                <div>{i.text}</div>
                <div className="ev">
                  {CAT_LABEL[i.category]}
                  {i.time ? <> · <a href="#" onClick={(e) => { e.preventDefault(); seek(i.time![0]); }}>{tc(i.time[0])}</a></> : null}
                  {i.confidence ? <> · <span className={`conf-${i.confidence}`}>{i.confidence} confidence</span></> : null}
                  {i.evidence ? <> · {i.evidence}</> : null}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Stat({k, v, u}: {k: string; v: React.ReactNode; u?: string}) {
  return <div className="stat"><div className="k">{k}</div><div className="v">{v}{u ? <small>{u}</small> : null}</div></div>;
}

// ── Library page ─────────────────────────────────────────────────────────

interface LibRow {asset: Asset; meta: {niche?: string; platform?: string; publishedAt?: string; inLibrary?: boolean}; breakdown: {summary: string; stats: Breakdown['stats']} | null; metrics: {values: Record<string, number>; source: string}[]}

export function LibraryPage({focus}: {focus?: string}) {
  const {data, reload} = useFetch<LibRow[]>('/api/library');
  useEvents((t) => { if (t === 'asset') void reload(); });
  const [sel, setSel] = useState<string | undefined>(focus);
  const current = sel ?? data?.[0]?.asset.id;
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 1400}}>
      <div className="row between">
        <div><h1>Reference library</h1><p className="dim mt8">Every reference you analyze lands here and feeds the Trend Lab. Tag niche, platform and date so patterns carry their context.</p></div>
        <div style={{width: 380}}><Dropzone role="reference" label="Drop a reference you have rights to analyze" compact /></div>
      </div>
      <div className="mt16" style={{display: 'grid', gridTemplateColumns: '300px 1fr', gap: 20}}>
        <div className="col gap8">
          {(data ?? []).map((r) => (
            <div key={r.asset.id} className={cx('card tight hover')} style={{cursor: 'pointer', borderColor: r.asset.id === current ? 'rgba(255,212,59,.5)' : undefined}} onClick={() => setSel(r.asset.id)}>
              <div className="row gap12">
                <div style={{width: 72, aspectRatio: '16/10', borderRadius: 6, background: `#18181c center/cover`, backgroundImage: r.asset.thumbnailUrl ? `url(${r.asset.thumbnailUrl})` : undefined, flexShrink: 0}} />
                <div className="grow">
                  <div className="ellipsis" style={{fontWeight: 600}}>{r.asset.name}</div>
                  <div className="muted" style={{fontSize: 11.5}}>{r.asset.duration ? dur(r.asset.duration) : 'link'} · {r.meta.niche ?? 'no niche'}{r.metrics.length ? ' · metrics' : ''}</div>
                </div>
              </div>
            </div>
          ))}
          {data && !data.length ? <div className="empty">No references yet.</div> : null}
        </div>
        <div className="col gap16" style={{minWidth: 0}}>
          {current && data ? <MetaEditor row={data.find((r) => r.asset.id === current)!} onSaved={reload} /> : null}
          {current ? <ReferenceBreakdown key={current} assetId={current} /> : null}
        </div>
      </div>
    </div></div>
  );
}

function MetaEditor({row, onSaved}: {row: LibRow; onSaved: () => void}) {
  const [m, setM] = useState(row.meta);
  const [metric, setMetric] = useState({views: '', averageViewPercentage: '', shares: '', saved: ''});
  useEffect(() => setM(row.meta), [row.asset.id]);
  const save = async () => {
    const metrics = Object.fromEntries(Object.entries(metric).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)]));
    try { await patch(`/api/library/${row.asset.id}`, {...m, metrics: Object.keys(metrics).length ? metrics : undefined}); toast('Saved', 'ok'); onSaved(); } catch (e) { toastError(e); }
  };
  return (
    <div className="card tight">
      <div className="grid3" style={{gridTemplateColumns: '1fr 1fr 1fr auto', alignItems: 'end'}}>
        <Field label="Niche"><input className="input sm" value={m.niche ?? ''} onChange={(e) => setM({...m, niche: e.target.value})} placeholder="e.g. cooking" /></Field>
        <Field label="Platform"><select className="select sm" value={m.platform ?? ''} onChange={(e) => setM({...m, platform: e.target.value})}><option value="">—</option><option value="instagram">Instagram</option><option value="youtube">YouTube</option><option value="tiktok">TikTok</option><option value="other">Other</option></select></Field>
        <Field label="Published"><input className="input sm" type="date" value={(m.publishedAt ?? '').slice(0, 10)} onChange={(e) => setM({...m, publishedAt: e.target.value ? new Date(e.target.value).toISOString() : undefined})} /></Field>
        <button className="btn sm primary" onClick={save}>Save</button>
      </div>
      <details className="mt8">
        <summary className="muted" style={{cursor: 'pointer', fontSize: 12}}>Add measured metrics you have for this video (manual entry, labelled as such)</summary>
        <div className="grid3 mt8" style={{gridTemplateColumns: 'repeat(4, 1fr)'}}>
          {Object.keys(metric).map((k) => <Field key={k} label={k}><input className="input sm" type="number" value={(metric as Record<string, string>)[k]} onChange={(e) => setMetric({...metric, [k]: e.target.value})} /></Field>)}
        </div>
        {row.metrics.length ? <div className="muted mt8 mono">Current: {row.metrics.map((x) => `${x.source}: ${Object.entries(x.values).map(([k, v]) => `${k}=${v}`).join(', ')}`).join(' | ')}</div> : null}
      </details>
    </div>
  );
}
