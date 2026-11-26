import React, {useState} from 'react';
import {Upload, RefreshCw, Wand2, Info, BarChart3, Eye} from 'lucide-react';
import {useFetch, post, del} from '../lib/api';
import {cx, navigate} from '../lib/util';
import {Field, Modal, toast, toastError} from './ui';
import type {Finding, MetricRow, LibraryEntry} from '../../shared/engine/trends';
import type {Recipe} from '../../shared/types';

const COMPONENT_LABEL: Record<string, string> = {opening: 'Opening', structure: 'Structure', captions: 'Captions & type', pacing: 'Pacing', visual: 'Visual', sound: 'Sound', ending: 'Ending'};

export function TrendLab() {
  const [niche, setNiche] = useState('');
  const [platform, setPlatform] = useState('');
  const {data, reload} = useFetch<{findings: Finding[]; n: number; note: string; entries: LibraryEntry[]; niches: string[]; platforms: string[]}>(`/api/trends?niche=${encodeURIComponent(niche)}&platform=${encodeURIComponent(platform)}`);
  const {data: metrics, reload: reloadMetrics} = useFetch<MetricRow[]>('/api/analytics');
  const {data: conns} = useFetch<any>('/api/connections');
  const {data: recipes} = useFetch<Recipe[]>('/api/recipes');
  const [picked, setPicked] = useState<string[]>([]);
  const [csvOpen, setCsvOpen] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const sync = async (p: 'youtube' | 'instagram') => {
    try { const r = await post(`/api/analytics/sync/${p}`); toast(`Imported ${r.imported} measured rows from ${p}`, 'ok'); reload(); reloadMetrics(); } catch (e) { toastError(e); }
  };
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 1320}}>
      <div className="row between">
        <div>
          <h1>Trend Lab</h1>
          <p className="dim mt8" style={{maxWidth: 760}}>Recurring components across the references <b>you</b> added — with sources, dates, sample sizes and evidence. Performance is shown only when measured data exists, and always as correlation. No scraped data, no invented trends, no viral formulas.</p>
        </div>
        <div className="row">
          <button className="btn" onClick={() => setCsvOpen(true)}><Upload size={14} /> Import analytics CSV</button>
          <button className="btn" disabled={!conns?.youtube?.connected} title={conns?.youtube?.connected ? '' : 'Connect YouTube first'} onClick={() => sync('youtube')}><RefreshCw size={14} /> YouTube Analytics</button>
          <button className="btn" disabled={!conns?.instagram?.connected} title={conns?.instagram?.connected ? '' : 'Connect Instagram first'} onClick={() => sync('instagram')}><RefreshCw size={14} /> Instagram Insights</button>
        </div>
      </div>

      <div className="row mt16 gap12 wrap">
        <select className="select" style={{width: 200}} value={niche} onChange={(e) => setNiche(e.target.value)}><option value="">All niches</option>{data?.niches.map((n) => <option key={n}>{n}</option>)}</select>
        <select className="select" style={{width: 170}} value={platform} onChange={(e) => setPlatform(e.target.value)}><option value="">All platforms</option>{data?.platforms.map((n) => <option key={n}>{n}</option>)}</select>
        <span className="muted">{data?.note}</span>
        <div className="grow" />
        <button className="btn primary" disabled={!picked.length} onClick={() => setTplOpen(true)}><Wand2 size={14} /> Turn {picked.length || ''} into a template</button>
      </div>

      <div className="mt16" style={{display: 'grid', gridTemplateColumns: '1fr 360px', gap: 20}}>
        <div>
          {(data?.findings ?? []).map((f) => {
            const on = picked.includes(f.id);
            const prev = f.prevalence.count / f.prevalence.n;
            return (
              <div key={f.id} className={cx('finding', on && 'on')}>
                <input type="checkbox" checked={on} onChange={() => setPicked(on ? picked.filter((x) => x !== f.id) : [...picked, f.id])} style={{marginTop: 3}} />
                <div>
                  <div className="row wrap"><span className="pill">{COMPONENT_LABEL[f.component]}</span><b>{f.label}:</b> <span style={{fontWeight: 650}}>{f.value}</span></div>
                  <div className="row mt8 gap8" style={{alignItems: 'flex-start'}}><Info size={13} className="muted" style={{marginTop: 2, flexShrink: 0}} /><span className="dim">Why this might work: {f.why} <span className="pill inf" style={{height: 17, fontSize: 10}}>inference</span></span></div>
                  {f.measured ? (
                    <div className="row mt8 gap8" style={{alignItems: 'flex-start'}}>
                      <BarChart3 size={13} color="var(--p-analytics)" style={{marginTop: 2, flexShrink: 0}} />
                      <span><span className="pill ok" style={{height: 17, fontSize: 10}}>measured</span> Avg <b>{f.measured.metric}</b> {f.measured.withMean} with this pattern (n={f.measured.nWith}) vs {f.measured.withoutMean} without (n={f.measured.nWithout}) · {f.measured.source}. <span className="muted">{f.measured.note}</span></span>
                    </div>
                  ) : <div className="muted mt8" style={{fontSize: 12}}>No measured performance for this pattern yet — import analytics or connect an account.</div>}
                  <details className="mt8">
                    <summary className="muted" style={{cursor: 'pointer', fontSize: 12}}>Evidence: {f.evidence.length} example(s) · {f.dateRange}{f.niches.length ? ` · ${f.niches.join(', ')}` : ''}</summary>
                    <table className="t mt8"><tbody>{f.evidence.map((e) => <tr key={e.assetId}><td><a href={`#/library/${e.assetId}`}>{e.name}</a></td><td className="dim">{e.detail}</td></tr>)}</tbody></table>
                    <div className="muted mt8" style={{fontSize: 11.5}}>Sources: {f.sources.join(' · ')}</div>
                  </details>
                </div>
                <div className="col gap4" style={{fontSize: 12}}>
                  <span className="muted">Prevalence</span>
                  <div className="bar"><div style={{width: `${prev * 100}%`}} /></div>
                  <span className="mono">{f.prevalence.count} of {f.prevalence.n} ({Math.round(prev * 100)}%)</span>
                  <span className={`conf-${f.confidence}`} style={{fontWeight: 650, marginTop: 6}}>{f.confidence} confidence</span>
                  <span className="muted" style={{fontSize: 11}}>{f.confidenceReason}</span>
                </div>
              </div>
            );
          })}
          {data && !data.findings.length ? <div className="empty">{data.note} <a href="#/library">Open the reference library →</a></div> : null}
        </div>
        <div className="col gap16">
          <div className="card">
            <h3>Examples in scope</h3>
            <p className="muted mt8" style={{fontSize: 12}}>Analyzed references from your library. Tag niche, platform and date there.</p>
            <table className="t mt8"><tbody>{(data?.entries ?? []).map((e) => <tr key={e.assetId}><td><a href={`#/library/${e.assetId}`}>{e.name}</a><div className="muted" style={{fontSize: 11}}>{e.niche ?? '—'} · {e.platform ?? '—'} · {e.origin}</div></td><td className="mono" style={{whiteSpace: 'nowrap'}}>{e.metrics ? <span className="pill ok" style={{height: 17}}>metrics</span> : null}</td></tr>)}</tbody></table>
          </div>
          <div className="card">
            <div className="row between"><h3>Measured analytics</h3>{metrics?.length ? <button className="btn sm ghost danger" onClick={async () => { if (confirm('Delete all imported analytics rows?')) { await del('/api/analytics'); reloadMetrics(); reload(); } }}>Clear</button> : null}</div>
            <p className="muted mt8" style={{fontSize: 12}}>{metrics?.length ?? 0} rows · {[...new Set((metrics ?? []).map((m) => m.source))].join(', ') || 'none yet'}. Rows link to references by URL or title.</p>
            <table className="t mt8"><tbody>{(metrics ?? []).slice(0, 12).map((m) => <tr key={m.id}><td className="ellipsis" style={{maxWidth: 160}}>{m.title ?? m.url}</td><td className="mono muted" style={{fontSize: 10.5}}>{Object.entries(m.values).slice(0, 3).map(([k, v]) => `${k}=${Math.round(v * 10) / 10}`).join(' ')}</td></tr>)}</tbody></table>
          </div>
          <div className="card">
            <h3>Test hooks instead of guessing</h3>
            <p className="dim mt8" style={{fontSize: 12.5}}>From any cut, “Hook test” creates variants with different opening lines and titles. Publish them, then record retention, completion, shares and saves — useful signals, not guarantees.</p>
            <button className="btn sm mt12" onClick={() => navigate('#/')}><Eye size={13} /> Open a project</button>
          </div>
        </div>
      </div>
      {csvOpen ? <CsvImport onClose={() => { setCsvOpen(false); reload(); reloadMetrics(); }} /> : null}
      {tplOpen ? <TemplateModal findingIds={picked} niche={niche} recipes={recipes ?? []} onClose={() => setTplOpen(false)} /> : null}
    </div></div>
  );
}

function CsvImport({onClose}: {onClose: () => void}) {
  const [csv, setCsv] = useState('');
  const [niche, setNiche] = useState('');
  const go = async () => {
    try { const r = await post('/api/analytics/import', {csv, niche: niche || undefined}); toast(`Imported ${r.imported} rows (${r.matched} matched to references)${r.unknownColumns.length ? ` · ignored: ${r.unknownColumns.join(', ')}` : ''}`, 'ok'); onClose(); } catch (e) { toastError(e); }
  };
  return (
    <Modal title="Import analytics CSV" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!csv.trim()} onClick={go}>Import</button></>}>
      <p className="dim">Export from YouTube Studio (Analytics → Advanced mode → Export) or Instagram, or build your own sheet. Recognized columns: <span className="mono">title, url, date, views, average percentage viewed (%), average view duration, completion rate, shares, saves, likes, comments, subscribers gained, niche, platform</span>.</p>
      <div className="row mt12"><input type="file" accept=".csv,text/csv" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()); }} /></div>
      <Field label="Or paste CSV"><textarea className="input mono" rows={8} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={'title,url,date,views,average percentage viewed (%),shares,saves\nMy reel,https://…,2026-10-01,12000,61.5,140,320'} /></Field>
      <Field label="Niche for these rows (optional)"><input className="input" value={niche} onChange={(e) => setNiche(e.target.value)} /></Field>
      <p className="muted mt8" style={{fontSize: 11.5}}>Imported values are labelled “measured (CSV import)”. They are stored only on this machine.</p>
    </Modal>
  );
}

function TemplateModal({findingIds, niche, recipes, onClose}: {findingIds: string[]; niche: string; recipes: Recipe[]; onClose: () => void}) {
  const [name, setName] = useState('My trend template');
  const [base, setBase] = useState(recipes.find((r) => r.id.startsWith('preset-'))?.id ?? '');
  const go = async () => {
    try { const r = await post('/api/trends/template', {findingIds, niche: niche || undefined, name, baseRecipeId: base}); toast(`Template “${r.name}” saved to recipes`, 'ok'); onClose(); } catch (e) { toastError(e); }
  };
  return (
    <Modal title="Turn patterns into an original template" onClose={onClose} footer={<><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={go}>Create template</button></>}>
      <p className="dim">The selected patterns are applied on top of a base recipe — timing, captions, pacing, sound and ending — producing your own template. No content from the examples is reused.</p>
      <div className="col gap12 mt12">
        <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Base recipe"><select className="select" value={base} onChange={(e) => setBase(e.target.value)}>{recipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
      </div>
    </Modal>
  );
}
