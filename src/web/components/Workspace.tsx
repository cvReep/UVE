import React, {useEffect, useRef, useState} from 'react';
import {Upload, Link as LinkIcon, FileText, Trash2, RefreshCw, Film, Music, Image as ImageIcon, CheckCircle2, AlertTriangle, Loader2} from 'lucide-react';
import {useEditor} from '../store/editor';
import {useEvents, useJobs, post, del} from '../lib/api';
import {cx, dur, bytes, navigate} from '../lib/util';
import {Field, Modal, Prov, Progress, toast, toastError} from './ui';
import {BriefFields} from './Home';
import {ReferenceBreakdown} from './Analyze';
import {RecipePanel} from './RecipeEditor';
import {CutsView} from './Cuts';
import {Editor} from './Editor';
import {ExportView, PublishView} from './ExportPublish';
import type {Asset} from '../../shared/types';

const TABS = [
  ['brief', 'Brief'], ['media', 'Media'], ['analyze', 'Analyze'], ['recipe', 'Recipe'], ['cuts', 'Cuts'], ['edit', 'Edit'], ['export', 'Export'], ['publish', 'Publish'],
] as const;

export function Workspace({projectId, tab}: {projectId: string; tab: string}) {
  const {project, load, refresh, refreshAssets, dirty, saving, saveError} = useEditor();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { load(projectId).catch((e) => setError(e.message)); }, [projectId, load]);
  useEvents((t, p) => {
    if (t === 'asset') void refreshAssets();
    if (t === 'project' && p.id === projectId && p.revision > (useEditor.getState().project?.revision ?? 0)) void refresh();
  });
  if (error) return <div className="page"><div className="empty">{error}</div></div>;
  if (!project) return <div className="page"><div className="muted">Loading…</div></div>;
  return (
    <>
      <div className="topbar">
        <a href="#/" className="crumb">Projects</a><span className="crumb">/</span>
        <span className="title ellipsis" style={{maxWidth: 420}}>{project.name}</span>
        <span className={cx('saving', dirty && 'dirty')}><i />{saveError ? <span style={{color: 'var(--bad)'}}>Save failed — retrying</span> : saving ? 'Saving…' : dirty ? 'Unsaved' : 'Saved'}</span>
        <div className="grow" />
        <span className="muted" style={{fontSize: 12}}>{project.cuts.length} cuts · {project.assetIds.length} files · {project.referenceIds.length} references</span>
      </div>
      <div className="tabs">
        {TABS.map(([id, label], i) => (
          <a key={id} href={`#/p/${projectId}/${id}`} className={cx(tab === id && 'on')}><span className="num">{i + 1}</span>{label}</a>
        ))}
      </div>
      {tab === 'brief' ? <BriefTab /> : tab === 'media' ? <MediaTab /> : tab === 'analyze' ? <AnalyzeTab /> : tab === 'recipe' ? <div className="page"><div className="page-inner"><RecipePanel /></div></div>
        : tab === 'cuts' ? <CutsView /> : tab === 'export' ? <ExportView /> : tab === 'publish' ? <PublishView /> : <Editor />}
    </>
  );
}

function BriefTab() {
  const {project, patchProject} = useEditor();
  if (!project) return null;
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 880}}>
      <h2>Creative brief</h2>
      <p className="dim mt8">The brief steers every automated decision: hook selection, length, captions, titles and post copy. Everything it produces stays editable.</p>
      <div className="card mt16">
        <Field label="Project name"><input className="input" value={project.name} onChange={(e) => patchProject((p) => ({...p, name: e.target.value}))} /></Field>
        <div className="mt16"><BriefFields brief={project.brief} onChange={(b) => patchProject((p) => ({...p, brief: b}))} /></div>
      </div>
      <div className="row mt16"><button className="btn primary" onClick={() => navigate(`#/p/${project.id}/media`)}>Next: media →</button></div>
    </div></div>
  );
}

function AnalyzeTab() {
  const {project, assets} = useEditor();
  const [sel, setSel] = useState<string | null>(null);
  if (!project) return null;
  const refs = project.referenceIds.map((id) => assets[id]).filter(Boolean);
  const current = sel ?? refs[0]?.id;
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 1400}}>
      <div className="row between">
        <div>
          <h2>Reference analysis</h2>
          <p className="dim mt8">Shot-by-shot breakdown of the edits you admire. Observations are measured from the file; inferences are the engine’s hypotheses about why they work.</p>
        </div>
        <div className="row">
          {refs.map((r) => <button key={r.id} className={cx('chip', r.id === current && 'on')} onClick={() => setSel(r.id)}>{r.name}</button>)}
          <a className="btn sm" href={`#/p/${project.id}/media`}>+ Add reference</a>
        </div>
      </div>
      <div className="mt16">
        {current ? <ReferenceBreakdown assetId={current} projectId={project.id} /> : <div className="empty">Add a reference video in <a href={`#/p/${project.id}/media`}>Media</a> — upload a file you have rights to, or paste a link.</div>}
      </div>
    </div></div>
  );
}

// ── Media ────────────────────────────────────────────────────────────────

export function MediaTab() {
  const {project, assets} = useEditor();
  const jobs = useJobs();
  const [urlOpen, setUrlOpen] = useState(false);
  const [scriptOpen, setScriptOpen] = useState(false);
  if (!project) return null;
  const footage = project.assetIds.map((id) => assets[id]).filter(Boolean);
  const refs = project.referenceIds.map((id) => assets[id]).filter(Boolean);
  const library = Object.values(assets).filter((a) => a.tags.includes('library'));
  const jobFor = (id: string) => Object.values(jobs).filter((j) => j.ref?.assetId === id && (j.state === 'running' || j.state === 'queued'))[0];
  const ready = footage.some((a) => a.analysis.state === 'done' && a.kind === 'video');
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 1320}}>
      <div className="row between">
        <div><h2>Media</h2><p className="dim mt8">Your footage, audio, images, script and brand assets — plus reference videos to learn from.</p></div>
        <div className="row">
          <button className="btn" onClick={() => setScriptOpen(true)}><FileText size={14} /> Add script</button>
          <button className="btn primary" disabled={!ready} onClick={() => navigate(`#/p/${project.id}/cuts`)}>Create first cuts →</button>
        </div>
      </div>
      <div className="grid2 mt16" style={{gridTemplateColumns: '1.4fr 1fr'}}>
        <section>
          <div className="row between"><h3>Your footage & assets</h3><span className="muted" style={{fontSize: 12}}>Video, audio, images, scripts</span></div>
          <div className="mt12"><Dropzone role="footage" projectId={project.id} label="Drop your footage here, or click to browse" /></div>
          <div className="assets mt12">{footage.map((a) => <AssetCard key={a.id} a={a} job={jobFor(a.id)} projectId={project.id} />)}</div>
        </section>
        <section>
          <div className="row between"><h3>References</h3><button className="btn sm" onClick={() => setUrlOpen(true)}><LinkIcon size={13} /> From link</button></div>
          <div className="mt12"><Dropzone role="reference" projectId={project.id} label="Drop a reference video you have rights to analyze" /></div>
          <div className="assets mt12">{refs.map((a) => <AssetCard key={a.id} a={a} job={jobFor(a.id)} projectId={project.id} reference />)}</div>
          <p className="muted mt12" style={{fontSize: 11.5}}>References are analyzed for craft only — timing, structure, typography, sound. Their footage, music and graphics are never placed in your cuts.</p>
        </section>
      </div>
      {library.length ? (
        <section className="mt24">
          <h3>Original sound library</h3>
          <p className="muted mt8" style={{fontSize: 12}}>Music beds and sound effects synthesized by this app — original and royalty-free. Used for suggested sound design; replace with your own licensed tracks any time.</p>
          <div className="assets mt12" style={{gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))'}}>{library.map((a) => <AssetCard key={a.id} a={a} projectId={project.id} libraryItem />)}</div>
        </section>
      ) : null}
      {urlOpen ? <UrlImport projectId={project.id} onClose={() => setUrlOpen(false)} /> : null}
      {scriptOpen ? <ScriptImport projectId={project.id} onClose={() => setScriptOpen(false)} /> : null}
    </div></div>
  );
}

export function Dropzone({role, projectId, label, compact}: {role: 'footage' | 'reference'; projectId?: string; label: string; compact?: boolean}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pending, setPending] = useState<File[] | null>(null);
  const upload = async (files: File[], rights = false) => {
    if (role === 'reference' && !rights) { setPending(files); return; }
    for (const f of files) {
      setBusy(f.name);
      const fd = new FormData();
      fd.append('role', role);
      if (projectId) fd.append('projectId', projectId);
      if (rights) fd.append('rightsConfirmed', 'true');
      fd.append('file', f);
      try {
        await post('/api/assets/upload', fd);
        toast(`Imported ${f.name} — analyzing…`, 'ok');
      } catch (e) { toastError(e); }
    }
    setBusy(null);
    await useEditor.getState().refreshAssets();
    if (projectId) await useEditor.getState().refresh();
  };
  return (
    <>
      <div className={cx('drop', over && 'over')} style={compact ? {padding: 10} : undefined} onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void upload([...e.dataTransfer.files]); }}>
        {busy ? <span className="row" style={{justifyContent: 'center'}}><Loader2 size={15} className="spin" /> Uploading {busy}…</span> : <span className="row" style={{justifyContent: 'center'}}><Upload size={15} /> {label}</span>}
        <input ref={input} type="file" multiple hidden accept="video/*,audio/*,image/*,.txt,.md,.srt" onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ''; }} />
      </div>
      {pending ? (
        <Modal title="Confirm your rights to this reference" onClose={() => setPending(null)} footer={<><button className="btn ghost" onClick={() => setPending(null)}>Cancel</button><button className="btn primary" onClick={() => { const f = pending; setPending(null); void upload(f, true); }}>I confirm — analyze it</button></>}>
          <p className="dim">You’re about to analyze <b>{pending.map((f) => f.name).join(', ')}</b>.</p>
          <ul className="dim" style={{paddingLeft: 18, lineHeight: 1.7}}>
            <li>Confirm you own this video or have permission to analyze it (for example your own post, a client’s file, or openly licensed media).</li>
            <li>The file stays on this machine. Only its structure is studied — cuts, pacing, typography, sound — to build an original recipe.</li>
            <li>Its footage, music and graphics will never be inserted into your edits.</li>
          </ul>
        </Modal>
      ) : null}
    </>
  );
}

function AssetCard({a, job, projectId, reference, libraryItem}: {a: Asset; job?: any; projectId: string; reference?: boolean; libraryItem?: boolean}) {
  const icon = a.kind === 'audio' ? <Music size={22} /> : a.kind === 'image' ? <ImageIcon size={22} /> : a.kind === 'script' ? <FileText size={22} /> : <Film size={22} />;
  const st = a.analysis.state;
  const stub = a.tags.includes('url-reference') && !a.file;
  return (
    <div className="asset" draggable={a.kind !== 'script'} onDragStart={(e) => e.dataTransfer.setData('text/uve-asset', a.id)}>
      <div className="thumb" style={{backgroundImage: a.thumbnailUrl ? `url(${a.thumbnailUrl})` : undefined}}>
        {!a.thumbnailUrl ? icon : null}
        {a.duration ? <span className="dur">{dur(a.duration)}</span> : null}
        <span className="state">
          {stub ? <span className="pill warn">Link only</span> : st === 'done' ? <span className="pill ok"><CheckCircle2 size={11} /> {a.analysis.transcript ? 'Analyzed + transcript' : 'Analyzed'}</span> : st === 'error' ? <span className="pill bad"><AlertTriangle size={11} /> Error</span> : st === 'none' && !job ? null : <span className="pill warn"><Loader2 size={11} className="spin" /> {job?.stage ?? 'Queued'}</span>}
        </span>
      </div>
      <div className="body">
        <div className="ellipsis" style={{fontWeight: 600}} title={a.originalName}>{a.name}</div>
        <div className="row between">
          <Prov p={{source: a.origin === 'generated' ? 'generated-asset' : reference ? 'reference' : 'user-file'}} />
          <span className="muted mono">{a.width ? `${a.width}×${a.height}` : a.kind}{a.size ? ` · ${bytes(a.size)}` : ''}</span>
        </div>
        {a.license && !libraryItem ? <div className="muted ellipsis" style={{fontSize: 11}} title={a.attribution}>{a.license}{a.attribution ? ` · ${a.attribution}` : ''}</div> : null}
        {job ? <Progress value={job.progress} /> : null}
        {a.analysis.error ? <div style={{color: 'var(--bad)', fontSize: 11}} className="ellipsis" title={a.analysis.error}>{a.analysis.error}</div> : null}
        {stub ? <AttachFile id={a.id} /> : null}
        {!libraryItem ? (
          <div className="row" style={{justifyContent: 'flex-end'}}>
            {reference && st === 'done' ? <a className="btn sm ghost" href={`#/p/${projectId}/analyze`}>Breakdown</a> : null}
            {st === 'error' ? <button className="btn sm ghost" onClick={() => post(`/api/assets/${a.id}/reprocess`, {role: reference ? 'reference' : 'footage'}).catch(toastError)}><RefreshCw size={12} /> Retry</button> : null}
            <button className="btn sm ghost danger" title="Remove from project" onClick={async () => {
              if (!confirm(`Remove “${a.name}” from this project? Choose OK to remove it here; delete the file itself from Storage.`)) return;
              try { await del(`/api/projects/${projectId}/assets/${a.id}`); await useEditor.getState().refresh(); } catch (e) { toastError(e); }
            }}><Trash2 size={12} /></button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AttachFile({id}: {id: string}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <button className="btn sm" onClick={() => { if (confirm('Attach a video file of this reference that you own or have permission to analyze?')) ref.current?.click(); }}><Upload size={12} /> Attach file to analyze</button>
      <input ref={ref} type="file" hidden accept="video/*" onChange={async (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const fd = new FormData();
        fd.append('rightsConfirmed', 'true');
        fd.append('file', f);
        try { await post(`/api/assets/${id}/attach`, fd); toast('Attached — analyzing…', 'ok'); } catch (err) { toastError(err); }
      }} />
    </>
  );
}

function UrlImport({projectId, onClose}: {projectId: string; onClose: () => void}) {
  const [url, setUrl] = useState('');
  const [info, setInfo] = useState<any>(null);
  const [rights, setRights] = useState(false);
  const [niche, setNiche] = useState('');
  const [busy, setBusy] = useState(false);
  const inspect = async () => { setBusy(true); try { setInfo(await post('/api/assets/url/inspect', {url})); } catch (e) { toastError(e); } setBusy(false); };
  const go = async () => {
    setBusy(true);
    try {
      await post('/api/assets/url', {url, projectId, role: 'reference', rightsConfirmed: rights, niche});
      toast(info?.kind === 'direct-media' ? 'Downloading and analyzing…' : 'Reference saved with official metadata.', 'ok');
      await useEditor.getState().refresh();
      onClose();
    } catch (e) { toastError(e); }
    setBusy(false);
  };
  return (
    <Modal title="Add a reference from a link" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button>{info ? <button className="btn primary" disabled={busy || (info.kind === 'direct-media' && !rights) || info.kind === 'unsupported'} onClick={go}>{info.kind === 'direct-media' ? 'Download & analyze' : 'Save reference'}</button> : <button className="btn primary" disabled={!url || busy} onClick={inspect}>Check link</button>}</>}>
      <div className="col gap12">
        <Field label="URL" hint="Direct media links (.mp4, .mov…) are downloaded. YouTube, Instagram and TikTok links use official metadata only — platforms don’t permit downloading their videos, so attach a file you have rights to.">
          <input className="input" autoFocus value={url} onChange={(e) => { setUrl(e.target.value); setInfo(null); }} placeholder="https://…" />
        </Field>
        <Field label="Niche / topic (for the Trend Lab)"><input className="input" value={niche} onChange={(e) => setNiche(e.target.value)} placeholder="e.g. fitness tips, product demos" /></Field>
        {info ? (
          <div className="card tight">
            <div className="row gap12">
              {info.thumbnail ? <img src={info.thumbnail} style={{width: 120, borderRadius: 8}} /> : null}
              <div className="grow"><div style={{fontWeight: 650}}>{info.title ?? url}</div>{info.author ? <div className="muted">{info.author}</div> : null}<div className="mt8 pill">{info.kind}</div></div>
            </div>
            {info.stats ? <div className="muted mt8 mono">{Object.entries(info.stats).map(([k, v]) => `${k}: ${v}`).join(' · ')} (YouTube Data API, public stats)</div> : null}
            <p className="dim mt8" style={{fontSize: 12}}>{info.note}</p>
            {info.kind === 'direct-media' ? <label className="row mt8"><input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} /> I own this media or have permission to analyze it.</label> : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function ScriptImport({projectId, onClose}: {projectId: string; onClose: () => void}) {
  const [text, setText] = useState('');
  return (
    <Modal title="Add a script" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!text.trim()} onClick={async () => { try { await post('/api/assets/script', {text, projectId, name: 'Script'}); await useEditor.getState().refresh(); await useEditor.getState().refreshAssets(); onClose(); } catch (e) { toastError(e); } }}>Add script</button></>}>
      <textarea className="input" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste your script or talking points. It is kept with the project as a reference for structure and on-screen text." />
    </Modal>
  );
}
