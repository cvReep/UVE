import React, {useEffect, useState} from 'react';
import {Download, Rocket, CheckCircle2, AlertTriangle, XCircle, Copy, Image as ImageIcon, FileText, Wand2, Send, ExternalLink, Loader2} from 'lucide-react';
import {useEditor} from '../store/editor';
import {post, useJobs, useFetch, ApiError} from '../lib/api';
import {bytes, cx, navigate, secs, tc} from '../lib/util';
import {Field, Modal, Progress, Prov, StatePill, toast, toastError} from './ui';
import {EXPORT_PRESETS, type ExportPreset} from '../../shared/presets';
import type {PreflightCheck} from '../../shared/checks';
import type {Platform, PostDraft} from '../../shared/types';
import {cutDuration} from '../../shared/timeline';

export function ExportView() {
  const {project, refresh, cut: getCut} = useEditor();
  const jobs = useJobs();
  const active = getCut();
  const [cutId, setCutId] = useState(active?.id ?? '');
  const [presetId, setPresetId] = useState<string>(project?.brief.platform ?? 'instagram-reels');
  const [custom, setCustom] = useState<Partial<ExportPreset>>({});
  const [checks, setChecks] = useState<PreflightCheck[] | null>(null);
  const [busy, setBusy] = useState(false);
  const cut = project?.cuts.find((c) => c.id === cutId) ?? active;
  useEffect(() => { if (!cutId && active) setCutId(active.id); }, [active?.id]);
  useEffect(() => {
    if (!project || !cut) return;
    setChecks(null);
    const save = useEditor.getState().dirty ? useEditor.getState().save() : Promise.resolve();
    save.then(() => post<{checks: PreflightCheck[]}>(`/api/projects/${project.id}/preflight`, {cutId: cut.id, preset: presetId, custom: presetId === 'custom' ? custom : undefined})).then((r) => setChecks(r.checks)).catch(toastError);
  }, [cut?.id, cut?.updatedAt, presetId, JSON.stringify(custom)]);
  if (!project) return null;
  if (!cut) return <div className="page"><div className="empty">Create a cut first.</div></div>;
  const blocking = checks?.some((c) => c.level === 'fail');
  const start = async () => {
    setBusy(true);
    try {
      if (useEditor.getState().dirty) await useEditor.getState().save();
      await post(`/api/projects/${project.id}/export`, {cutId: cut.id, preset: presetId === 'custom' ? 'instagram-reels' : presetId, custom: presetId === 'custom' ? custom : undefined});
      await refresh();
      toast('Export started', 'ok');
    } catch (e) {
      if (e instanceof ApiError && e.body.checks) setChecks(e.body.checks as PreflightCheck[]);
      toastError(e);
    }
    setBusy(false);
  };
  const presets = {...EXPORT_PRESETS};
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 1240}}>
      <div style={{display: 'grid', gridTemplateColumns: '1.1fr 1fr', gap: 20}}>
        <div className="col gap16">
          <div className="card col gap12">
            <div className="row between"><h2>Export</h2>
              <select className="select" style={{width: 260}} value={cut.id} onChange={(e) => setCutId(e.target.value)}>{project.cuts.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.settings.aspect} · {secs(cutDuration(c, false))}</option>)}</select>
            </div>
            <div className="presets">
              {Object.values(presets).map((p) => (
                <div key={p.id} className={cx('preset', presetId === p.id && 'on')} onClick={() => setPresetId(p.id)}>
                  <div style={{fontWeight: 650}}>{p.label}</div>
                  <div className="muted mono" style={{fontSize: 10.5}}>{p.width ? `${p.width}×${p.height}` : 'cut size'} · {p.codec.toUpperCase()} · {p.loudnessTarget} LUFS</div>
                </div>
              ))}
              <div className={cx('preset', presetId === 'custom' && 'on')} onClick={() => setPresetId('custom')}><div style={{fontWeight: 650}}>Custom</div><div className="muted" style={{fontSize: 10.5}}>Resolution, fps, quality</div></div>
            </div>
            {presetId === 'custom' ? (
              <div className="grid3" style={{gridTemplateColumns: 'repeat(5, 1fr)'}}>
                <Field label="Width"><input className="input sm" type="number" value={custom.width ?? cut.settings.width} onChange={(e) => setCustom({...custom, width: Number(e.target.value), height: Math.round(Number(e.target.value) * cut.settings.height / cut.settings.width / 2) * 2, aspect: cut.settings.aspect})} /></Field>
                <Field label="Height"><input className="input sm" type="number" disabled value={custom.height ?? cut.settings.height} /></Field>
                <Field label="Codec"><select className="select sm" value={custom.codec ?? 'h264'} onChange={(e) => setCustom({...custom, codec: e.target.value as ExportPreset['codec']})}><option value="h264">H.264</option><option value="h265">H.265</option><option value="vp9">VP9</option><option value="prores">ProRes</option></select></Field>
                <Field label="Quality (CRF)"><input className="input sm" type="number" value={custom.crf ?? 18} onChange={(e) => setCustom({...custom, crf: Number(e.target.value)})} /></Field>
                <Field label="Loudness"><input className="input sm" type="number" value={custom.loudnessTarget ?? -14} onChange={(e) => setCustom({...custom, loudnessTarget: Number(e.target.value)})} /></Field>
              </div>
            ) : <ul className="rationale">{(presets[presetId]?.notes ?? []).map((n) => <li key={n}>{n}</li>)}</ul>}
          </div>
          <div className="card">
            <div className="row between"><h3>Pre-export checks</h3>{checks ? <span className="muted">{checks.filter((c) => c.level === 'pass').length}/{checks.length} passed</span> : <Loader2 size={14} className="spin" />}</div>
            <div className="mt8">
              {(checks ?? []).map((c) => (
                <div key={c.id} className="check">
                  {c.level === 'pass' ? <CheckCircle2 size={16} color="var(--ok)" /> : c.level === 'warn' ? <AlertTriangle size={16} color="var(--warn)" /> : <XCircle size={16} color="var(--bad)" />}
                  <div><div style={{fontWeight: 600}}>{c.title}{c.at !== undefined ? <a href="#" className="mono" style={{marginLeft: 8, fontWeight: 400}} onClick={(e) => { e.preventDefault(); useEditor.getState().setActiveCut(cut.id); useEditor.getState().seek(c.at!); navigate(`#/p/${project.id}/edit`); }}>at {c.at.toFixed(1)} s →</a> : null}</div><div className="dim" style={{fontSize: 12}}>{c.detail}</div></div>
                </div>
              ))}
            </div>
            <div className="row mt12">
              <button className="btn primary" disabled={busy || !checks || blocking} onClick={start}><Rocket size={14} /> {blocking ? 'Fix blocking checks to export' : 'Export video'}</button>
              <a className="btn" href={`/api/projects/${project.id}/cuts/${cut.id}/srt`}><FileText size={14} /> Captions (.srt)</a>
            </div>
          </div>
        </div>
        <div className="card">
          <h3>Exports</h3>
          <p className="muted mt8" style={{fontSize: 12}}>Rendered by the same engine as the preview, then mastered (EBU R128 two-pass) and verified with ffprobe.</p>
          <div className="mt12">
            {project.exports.map((e) => {
              const job = Object.values(jobs).find((j) => j.ref?.exportId === e.id && (j.state === 'running' || j.state === 'queued'));
              return (
                <div key={e.id} className="export-row" style={{gridTemplateColumns: '1fr'}}>
                  <div className="row between"><div><b>{e.cutName}</b> <span className="muted">· {e.preset}</span></div><StatePill state={e.state} /></div>
                  {job ? <><Progress value={job.progress} /><span className="muted" style={{fontSize: 11.5}}>{job.stage} · {Math.round(job.progress * 100)}%</span></> : null}
                  {e.state === 'done' && e.url ? (
                    <div className="row gap12" style={{alignItems: 'flex-start'}}>
                      <video src={e.url} controls style={{width: (e.width ?? 9) > (e.height ?? 16) ? 220 : 120, borderRadius: 8, background: '#000'}} />
                      <div className="col gap4" style={{fontSize: 12}}>
                        <span className="mono">{e.width}×{e.height} · {e.duration?.toFixed(2)} s · {bytes(e.size ?? 0)}</span>
                        <span className="mono">{e.lufs ?? '—'} LUFS · true peak {e.truePeak ?? '—'} dBTP</span>
                        <div className="row mt8"><a className="btn sm" href={e.url} download><Download size={13} /> Download</a><button className="btn sm primary" onClick={() => navigate(`#/p/${project.id}/publish`)}><Send size={13} /> Prepare post</button></div>
                      </div>
                    </div>
                  ) : null}
                  {e.error ? <div style={{color: 'var(--bad)', fontSize: 12}}>{e.error}</div> : null}
                </div>
              );
            })}
            {!project.exports.length ? <div className="empty">No exports yet.</div> : null}
          </div>
        </div>
      </div>
    </div></div>
  );
}

// ── Publish ──────────────────────────────────────────────────────────────

const PLATFORM_LABEL: Record<Platform, string> = {'instagram-reels': 'Instagram Reels', 'youtube-shorts': 'YouTube Shorts', youtube: 'YouTube'};

export function PublishView() {
  const {project, refresh, patchProject} = useEditor();
  const {data: conns} = useFetch<any>('/api/connections');
  const done = project?.exports.filter((e) => e.state === 'done') ?? [];
  const [exportId, setExportId] = useState(done[0]?.id ?? '');
  const [platform, setPlatform] = useState<Platform>(project?.brief.platform ?? 'instagram-reels');
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<any>(null);
  useEffect(() => { if (!exportId && done[0]) setExportId(done[0].id); }, [done.length]);
  if (!project) return null;
  const exp = project.exports.find((e) => e.id === exportId);
  const draft = exp ? project.postDrafts.find((d) => d.cutId === exp.cutId && d.platform === platform) : undefined;
  const target: 'youtube' | 'instagram' = platform === 'instagram-reels' ? 'instagram' : 'youtube';
  const conn = conns?.[target];
  const setDraft = (patch: Partial<PostDraft>) => draft && patchProject((p) => ({...p, postDrafts: p.postDrafts.map((d) => (d.id === draft.id ? {...d, ...patch, provenance: {...d.provenance, humanEdited: true}, updatedAt: new Date().toISOString()} : d))}));
  const suggest = async () => {
    if (!exp) return;
    setBusy('suggest');
    try { if (useEditor.getState().dirty) await useEditor.getState().save(); await post(`/api/projects/${project.id}/post-drafts`, {cutId: exp.cutId, platform}); await refresh(); } catch (e) { toastError(e); }
    setBusy(null);
  };
  const copy = (text: string, what: string) => { void navigator.clipboard.writeText(text).then(() => toast(`${what} copied`, 'ok')); };
  const prepare = async () => {
    if (!exp || !draft) return;
    setBusy('prepare');
    try { await useEditor.getState().save(); setConfirm(await post(`/api/projects/${project.id}/publish/prepare`, {exportId: exp.id, postDraftId: draft.id, platform: target, privacy: draft.privacy})); }
    catch (e) { toastError(e); }
    setBusy(null);
  };
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 1240}}>
      <div className="row between">
        <div><h2>Publish</h2><p className="dim mt8">Prepare the post, review everything, then publish with an explicit confirmation — or copy the details and post manually. Nothing is ever posted automatically.</p></div>
      </div>
      {!done.length ? <div className="empty mt16">Export a video first (Export tab).</div> : (
        <div className="mt16" style={{display: 'grid', gridTemplateColumns: '300px 1fr', gap: 20}}>
          <div className="col gap12">
            <Field label="Export"><select className="select" value={exportId} onChange={(e) => setExportId(e.target.value)}>{done.map((e) => <option key={e.id} value={e.id}>{e.cutName} · {e.preset}</option>)}</select></Field>
            {exp ? <video src={exp.url} controls style={{width: '100%', borderRadius: 10, background: '#000', maxHeight: 460}} /> : null}
            <a className="btn" href={exp?.url} download><Download size={14} /> Download video</a>
          </div>
          <div className="col gap16">
            <div className="seg">{(Object.keys(PLATFORM_LABEL) as Platform[]).map((p) => <button key={p} className={platform === p ? 'on' : ''} onClick={() => setPlatform(p)}>{PLATFORM_LABEL[p]}</button>)}</div>
            {conn && !conn.connected ? (
              <div className="card tight row gap12" style={{borderColor: 'rgba(251,191,36,.35)'}}>
                <AlertTriangle size={18} color="var(--warn)" />
                <div className="grow">
                  <b>{target === 'youtube' ? 'YouTube' : 'Instagram'} isn’t connected.</b>
                  <div className="dim" style={{fontSize: 12}}>{conn.configured ? 'Connect your account to publish from here.' : `Add your ${target === 'youtube' ? 'Google OAuth client' : 'Meta app'} credentials first.`} Meanwhile, everything below is copy-ready for manual posting.</div>
                </div>
                <a className="btn sm" href="#/connections">Set up connection</a>
              </div>
            ) : null}
            {!draft ? (
              <div className="card"><p className="dim">Generate a title, description, caption, hashtags, thumbnail and posting-time guidance for {PLATFORM_LABEL[platform]}. All of it stays editable.</p><button className="btn primary mt12" disabled={!!busy} onClick={suggest}><Wand2 size={14} /> {busy === 'suggest' ? 'Writing…' : 'Suggest post details'}</button></div>
            ) : (
              <div className="card col gap12">
                <div className="row between"><h3>{PLATFORM_LABEL[platform]} post</h3><div className="row"><Prov p={draft.provenance} /><button className="btn sm ghost" onClick={suggest} disabled={!!busy}><Wand2 size={12} /> Rewrite</button></div></div>
                <Field label={`Title (${draft.title.length}/${platform === 'youtube' ? 100 : 70})`}><div className="row"><input className="input" value={draft.title} onChange={(e) => setDraft({title: e.target.value})} /><button className="btn icon sm ghost" onClick={() => copy(draft.title, 'Title')}><Copy size={13} /></button></div></Field>
                {platform !== 'instagram-reels' ? <Field label="Description"><div className="row" style={{alignItems: 'flex-start'}}><textarea className="input" rows={6} value={draft.description} onChange={(e) => setDraft({description: e.target.value})} /><button className="btn icon sm ghost" onClick={() => copy(draft.description, 'Description')}><Copy size={13} /></button></div></Field> : null}
                {platform === 'instagram-reels' ? <Field label={`Caption (${draft.caption.length}/2200)`}><div className="row" style={{alignItems: 'flex-start'}}><textarea className="input" rows={7} value={draft.caption} onChange={(e) => setDraft({caption: e.target.value})} /><button className="btn icon sm ghost" onClick={() => copy(draft.caption, 'Caption')}><Copy size={13} /></button></div></Field> : null}
                <Field label="Hashtags" hint="Suggested from your transcript and brief — not from trend data."><div className="row"><input className="input" value={draft.hashtags.join(' ')} onChange={(e) => setDraft({hashtags: e.target.value.split(/\s+/).filter(Boolean)})} /><button className="btn icon sm ghost" onClick={() => copy(draft.hashtags.join(' '), 'Hashtags')}><Copy size={13} /></button></div></Field>
                <div className="grid2" style={{gridTemplateColumns: 'auto 1fr', alignItems: 'start'}}>
                  <div className="col gap8">
                    <span className="lbl">Thumbnail / cover</span>
                    {draft.thumbnailUrl ? <img src={`${draft.thumbnailUrl}?v=${encodeURIComponent(draft.updatedAt)}`} style={{width: 140, borderRadius: 8}} /> : <div className="empty" style={{width: 140, padding: 20}}><ImageIcon size={18} /></div>}
                    <ThumbPicker draft={draft} projectId={project.id} />
                  </div>
                  <div className="col gap12">
                    <Field label="Posting time"><div className="card tight"><b>{draft.postingTimeSuggestion}</b><div className="muted mt8" style={{fontSize: 11.5}}>{draft.postingTimeEvidence}</div></div></Field>
                    {target === 'youtube' ? <Field label="Visibility"><select className="select" value={draft.privacy} onChange={(e) => setDraft({privacy: e.target.value as PostDraft['privacy']})}><option value="private">Private</option><option value="unlisted">Unlisted</option><option value="public">Public</option></select></Field> : null}
                  </div>
                </div>
                <div className="row">
                  <button className="btn primary" disabled={!!busy || !conn?.connected} onClick={prepare} title={conn?.connected ? '' : 'Connect the account first'}><Send size={14} /> Review & publish…</button>
                  <button className="btn" onClick={() => copy(`${draft.title}\n\n${platform === 'instagram-reels' ? draft.caption : draft.description}\n\n${draft.hashtags.join(' ')}`, 'Post details')}><Copy size={14} /> Copy all</button>
                  {draft.thumbnailUrl ? <a className="btn" href={draft.thumbnailUrl} download><ImageIcon size={14} /> Thumbnail</a> : null}
                </div>
              </div>
            )}
            {project.publishes.length ? (
              <div className="card">
                <h3>Publishing history</h3>
                {project.publishes.map((p) => (
                  <div key={p.id} className="export-row" style={{gridTemplateColumns: '1fr'}}>
                    <div className="row between"><span><b>{p.platform === 'youtube' ? 'YouTube' : 'Instagram'}</b> <span className="muted">{new Date(p.createdAt).toLocaleString()}</span></span><StatePill state={p.state} /></div>
                    <div className="dim" style={{fontSize: 12}}>{p.message}</div>
                    {p.permalink && (p.state === 'published' || p.state === 'processing') ? <a href={p.permalink} target="_blank" rel="noreferrer"><ExternalLink size={12} /> {p.permalink}</a> : null}
                    <details><summary className="muted" style={{fontSize: 11.5, cursor: 'pointer'}}>Log</summary>{p.log.map((l, i) => <div key={i} className="mono muted" style={{fontSize: 11}}>{new Date(l.t).toLocaleTimeString()} — {l.msg}</div>)}</details>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      )}
      {confirm ? <ConfirmPublish data={confirm} projectId={project.id} onClose={() => { setConfirm(null); void refresh(); }} /> : null}
    </div></div>
  );
}

function ThumbPicker({draft, projectId}: {draft: PostDraft; projectId: string}) {
  const cut = useEditor((s) => s.project?.cuts.find((c) => c.id === draft.cutId));
  const [t, setT] = useState(draft.thumbnailTime);
  const [busy, setBusy] = useState(false);
  const max = cut ? cutDuration(cut, false) : 10;
  return (
    <div className="col gap4" style={{width: 140}}>
      <input type="range" min={0} max={max} step={0.1} value={t} onChange={(e) => setT(Number(e.target.value))} />
      <button className="btn sm" disabled={busy} onClick={async () => { setBusy(true); try { await post(`/api/projects/${projectId}/post-drafts/${draft.id}/thumbnail`, {time: t}); await useEditor.getState().refresh(); } catch (e) { toastError(e); } setBusy(false); }}>{busy ? 'Rendering…' : `Frame at ${t.toFixed(1)} s`}</button>
    </div>
  );
}

function ConfirmPublish({data, projectId, onClose}: {data: any; projectId: string; onClose: () => void}) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const pv = data.preview;
  const go = async () => {
    setBusy(true);
    try {
      await post(`/api/projects/${projectId}/publish/${data.publish.id}/confirm`, {confirmToken: data.confirmToken, typed});
      toast('Publishing started — status updates below.', 'ok');
      onClose();
    } catch (e) { toastError(e); }
    setBusy(false);
  };
  return (
    <Modal title={`Publish to ${pv.platform === 'youtube' ? 'YouTube' : 'Instagram'}?`} onClose={async () => { await post(`/api/projects/${projectId}/publish/${data.publish.id}/cancel`).catch(() => null); onClose(); }}
      footer={<><button className="btn ghost" onClick={async () => { await post(`/api/projects/${projectId}/publish/${data.publish.id}/cancel`).catch(() => null); onClose(); }}>Cancel</button><button className="btn primary" disabled={typed !== data.confirmPhrase || busy} onClick={go}><Send size={14} /> Publish now</button></>}>
      <div className="col gap12">
        <div className="row gap12" style={{alignItems: 'flex-start'}}>
          {pv.thumbnailUrl ? <img src={pv.thumbnailUrl} style={{width: 120, borderRadius: 8}} /> : null}
          <div className="grow col gap4">
            <div><span className="muted">Account:</span> <b>{pv.account}</b></div>
            <div><span className="muted">Title:</span> {pv.title}</div>
            <div className="muted" style={{whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 120, overflow: 'auto'}}>{pv.description}</div>
            <div className="mono muted">{pv.file} · {pv.width}×{pv.height} · {pv.duration?.toFixed(1)} s · {bytes(pv.size ?? 0)}{pv.platform === 'youtube' ? ` · ${pv.privacy}` : ''}</div>
          </div>
        </div>
        <div className="confirm-box">
          This will upload the video to <b>{pv.account}</b>. It is only marked as published once {pv.platform === 'youtube' ? 'YouTube' : 'Instagram'} confirms it.
          <div className="field mt12"><label>Type <b className="mono">{data.confirmPhrase}</b> to confirm</label><input className="input mono" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} /></div>
        </div>
      </div>
    </Modal>
  );
}
