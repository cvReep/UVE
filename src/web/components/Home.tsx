import React, {useState} from 'react';
import {Plus, Sparkles, Film, Trash2} from 'lucide-react';
import {useFetch, post, del} from '../lib/api';
import {ago, navigate} from '../lib/util';
import {Modal, Field, toastError, toast} from './ui';
import {DEFAULT_BRIEF} from '../../shared/presets';
import type {Brief} from '../../shared/types';

interface ProjectSummary {id: string; name: string; updatedAt: string; cuts: number; exports: number; thumbnailUrl?: string; brief: Brief}

export function Home() {
  const {data: projects, reload} = useFetch<ProjectSummary[]>('/api/projects');
  const {data: health} = useFetch<any>('/api/health');
  const [creating, setCreating] = useState(false);
  return (
    <div className="page">
      <div className="page-inner">
        <div className="hero">
          <div className="card" style={{padding: 28, background: 'linear-gradient(135deg, #15151a 0%, #101013 60%)'}}>
            <h4>Ultimate Video Editor</h4>
            <h1 className="mt12">Study the edits you admire.<br />Make <em>your own</em>, better.</h1>
            <p className="dim mt12" style={{maxWidth: 560, fontSize: 14}}>
              Analyze a reference shot by shot, turn its craft into an editable recipe, and get several distinct first cuts of your footage —
              reframed, captioned, sound-designed — then refine them on a real timeline and publish.
            </p>
            <div className="row mt24 gap12">
              <button className="btn primary" onClick={() => setCreating(true)}><Plus size={15} /> New project</button>
              <a className="btn" href="#/library"><Film size={15} /> Analyze a reference</a>
            </div>
            <div className="flow">
              {[['01', 'Import'], ['02', 'Analyze'], ['03', 'Recipe'], ['04', 'First cuts'], ['05', 'Refine'], ['06', 'Publish']].map(([n, l]) => <div key={n}><b>{n}</b>{l}</div>)}
            </div>
          </div>
          <div className="card col gap12">
            <h4>System</h4>
            {health ? (
              <>
                <Status ok label="Media engine" detail="ffmpeg · OpenCV · Remotion renderer" />
                <Status ok={health.worker?.faster_whisper === 'ok'} label="Speech-to-text" detail={health.worker?.faster_whisper === 'ok' ? `Whisper (${health.worker.whisper_model_cache})` : 'PocketSphinx fallback'} />
                <Status ok={health.worker?.yunet_model === 'ok'} label="Face tracking & reframing" detail="YuNet face detector + speaker activity" />
                <Status ok={health.worker?.rapidocr_onnxruntime === 'ok'} label="On-screen text (OCR)" detail="Reads titles & captions in references" />
                <Status ok={health.creative.provider === 'claude'} warn={health.creative.provider !== 'claude'} label="Creative model" detail={health.creative.provider === 'claude' ? health.creative.model : 'Heuristic engine — add ANTHROPIC_API_KEY for Claude'} />
                <Status ok={health.connections.youtube.connected} warn={!health.connections.youtube.connected} label="YouTube" detail={health.connections.youtube.connected ? health.connections.youtube.account.accountName : health.connections.youtube.configured ? 'Ready to connect' : 'Needs Google OAuth client'} href="#/connections" />
                <Status ok={health.connections.instagram.connected} warn={!health.connections.instagram.connected} label="Instagram" detail={health.connections.instagram.connected ? health.connections.instagram.account.accountName : health.connections.instagram.configured ? 'Ready to connect' : 'Needs Meta app credentials'} href="#/connections" />
              </>
            ) : <span className="muted">Checking…</span>}
          </div>
        </div>
        <div className="row between">
          <h2>Projects</h2>
          <button className="btn sm" onClick={() => setCreating(true)}><Plus size={13} /> New</button>
        </div>
        <div className="projects mt16">
          {(projects ?? []).map((p) => (
            <div key={p.id} className="pcard" onClick={() => navigate(`#/p/${p.id}/${p.cuts ? 'edit' : 'media'}`)}>
              <div className="thumb" style={{backgroundImage: p.thumbnailUrl ? `url(${p.thumbnailUrl})` : undefined}}>
                <button className="btn icon sm ghost" style={{position: 'absolute', right: 6, top: 6, background: 'rgba(0,0,0,.5)'}} title="Delete project" onClick={async (e) => {
                  e.stopPropagation();
                  if (!confirm(`Delete “${p.name}”? Its exports are removed. Media used only by this project is kept unless you choose to delete it in Storage.`)) return;
                  try { await del(`/api/projects/${p.id}`); toast('Project deleted'); reload(); } catch (err) { toastError(err); }
                }}><Trash2 size={13} /></button>
              </div>
              <div className="meta">
                <div style={{fontWeight: 650}} className="ellipsis">{p.name}</div>
                <div className="muted row mt8" style={{fontSize: 12}}>{p.cuts} cut{p.cuts === 1 ? '' : 's'} · {p.exports} export{p.exports === 1 ? '' : 's'} · {ago(p.updatedAt)}</div>
              </div>
            </div>
          ))}
          {projects && !projects.length ? (
            <div className="empty" style={{gridColumn: '1/-1'}}>
              <Sparkles size={22} />
              <p className="mt8">No projects yet. Create one, or load the demo: <span className="mono">npm run samples && npm run demo</span></p>
            </div>
          ) : null}
        </div>
      </div>
      {creating ? <NewProject onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function Status({ok, warn, label, detail, href}: {ok: boolean; warn?: boolean; label: string; detail: string; href?: string}) {
  return (
    <div className="row" style={{alignItems: 'flex-start'}}>
      <span className="pill" style={{width: 8, height: 8, padding: 0, marginTop: 6, background: ok ? 'var(--ok)' : warn ? 'var(--warn)' : 'var(--bad)'}} />
      <div className="grow">
        <div style={{fontWeight: 600}}>{label}</div>
        <div className="muted" style={{fontSize: 12}}>{href ? <a href={href}>{detail}</a> : detail}</div>
      </div>
    </div>
  );
}

export function NewProject({onClose}: {onClose: () => void}) {
  const [name, setName] = useState('');
  const [brief, setBrief] = useState<Brief>({...DEFAULT_BRIEF});
  const create = async () => {
    try {
      const p = await post<{id: string}>('/api/projects', {name: name || brief.title || 'Untitled project', brief});
      onClose();
      navigate(`#/p/${p.id}/media`);
    } catch (e) { toastError(e); }
  };
  return (
    <Modal title="New project" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={create}>Create project</button></>}>
      <div className="col gap12">
        <Field label="Project name"><input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Product launch teaser" /></Field>
        <BriefFields brief={brief} onChange={setBrief} compact />
      </div>
    </Modal>
  );
}

export function BriefFields({brief, onChange, compact}: {brief: Brief; onChange: (b: Brief) => void; compact?: boolean}) {
  const f = <K extends keyof Brief>(k: K) => ({value: brief[k] as string | number, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => onChange({...brief, [k]: (typeof brief[k] === 'number' ? Number(e.target.value) : e.target.value) as Brief[K]})});
  return (
    <div className="col gap12">
      <div className="grid3">
        <Field label="Platform"><select className="select" {...f('platform')}><option value="instagram-reels">Instagram Reels (9:16)</option><option value="youtube-shorts">YouTube Shorts (9:16)</option><option value="youtube">YouTube (16:9)</option></select></Field>
        <Field label="Content type"><select className="select" {...f('contentType')}><option value="talking-head">Talking head / dialogue</option><option value="educational">Educational</option><option value="gaming">Gaming clip</option><option value="event-recap">Event recap</option><option value="repurpose">Long-form → short-form</option></select></Field>
        <Field label="Target length (s)"><input className="input" type="number" min={6} max={600} {...f('targetDuration')} /></Field>
      </div>
      <div className="grid2">
        <Field label="Audience"><input className="input" placeholder="Who is this for?" {...f('audience')} /></Field>
        <Field label="Purpose"><input className="input" placeholder="What should they feel, learn or do?" {...f('purpose')} /></Field>
      </div>
      <div className="grid2">
        <Field label="Tone"><input className="input" {...f('tone')} /></Field>
        <Field label="Call to action"><input className="input" {...f('ctaText')} /></Field>
      </div>
      {!compact ? (
        <>
          <div className="grid2">
            <Field label="On-screen hook title (optional)" hint="Leave empty to have one written from your strongest line."><input className="input" {...f('title')} /></Field>
            <Field label="References (notes)"><input className="input" placeholder="Edits you admire and why" {...f('references')} /></Field>
          </div>
          <div className="grid3">
            <Field label="Speaker name (lower third)"><input className="input" {...f('speakerName')} /></Field>
            <Field label="Speaker title"><input className="input" {...f('speakerTitle')} /></Field>
            <Field label="Brand accent"><div className="row"><input type="color" value={brief.brandColor} onChange={(e) => onChange({...brief, brandColor: e.target.value})} style={{width: 36, height: 32, border: 0, background: 'none'}} /><input className="input mono" {...f('brandColor')} /></div></Field>
          </div>
          <Field label="Constraints"><textarea className="input" rows={2} {...f('constraints')} /></Field>
        </>
      ) : null}
    </div>
  );
}
