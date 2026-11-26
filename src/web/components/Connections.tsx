import React, {useEffect} from 'react';
import {Play as Youtube, Camera as Instagram, ShieldCheck, Trash2, HardDrive, AlertTriangle} from 'lucide-react';
import {useFetch, del, post} from '../lib/api';
import {bytes} from '../lib/util';
import {toast, toastError} from './ui';

export function Connections({params}: {params: URLSearchParams}) {
  const {data, reload} = useFetch<any>('/api/connections');
  useEffect(() => {
    if (params.get('connected')) toast(`${params.get('connected')} connected`, 'ok');
    if (params.get('error')) toast(params.get('error')!, 'error');
  }, []);
  if (!data) return <div className="page muted">Loading…</div>;
  const card = (key: 'youtube' | 'instagram', name: string, icon: React.ReactNode, color: string, publishNote: string) => {
    const c = data[key];
    return (
      <div className="card conn">
        <div className="logo" style={{background: color}}>{icon}</div>
        <div>
          <div className="row"><h3>{name}</h3>{c.connected ? <span className="pill ok">Connected</span> : c.configured ? <span className="pill warn">Ready to connect</span> : <span className="pill">Not configured</span>}</div>
          {c.connected ? (
            <div className="mt8 dim">Signed in as <b>{c.account.accountName}</b> since {new Date(c.account.connectedAt).toLocaleDateString()}{c.account.expiresAt ? ` · token renews before ${new Date(c.account.expiresAt).toLocaleDateString()}` : ''}. Scopes: <span className="mono" style={{fontSize: 11}}>{c.account.scopes.map((s: string) => s.replace('https://www.googleapis.com/auth/', '')).join(', ')}</span></div>
          ) : (
            <>
              <p className="dim mt8">{publishNote}</p>
              {c.setup ? <><div className="mt12" style={{fontWeight: 600}}>Setup (one time)</div><ol className="steps">{c.setup.map((s: string) => <li key={s}>{s}</li>)}</ol></> : null}
              <div className="mt12 mono muted" style={{fontSize: 11.5}}>Redirect URI: {c.redirectUri}</div>
              {key === 'instagram' && c.httpsRequired ? <div className="row mt8" style={{color: 'var(--warn)', fontSize: 12}}><AlertTriangle size={13} /> Meta requires an HTTPS redirect URI — set UVE_PUBLIC_BASE_URL to an https tunnel URL.</div> : null}
            </>
          )}
        </div>
        <div className="col">
          {c.connected ? (
            <button className="btn danger" onClick={async () => { if (!confirm(`Disconnect ${name}? Tokens are revoked (where supported) and deleted from this machine.`)) return; try { await del(`/api/connections/${key}`); reload(); toast('Disconnected'); } catch (e) { toastError(e); } }}><Trash2 size={14} /> Disconnect</button>
          ) : (
            <a className={`btn ${c.configured ? 'primary' : ''}`} aria-disabled={!c.configured} href={c.configured ? `/api/connections/${key}/start?returnTo=${encodeURIComponent(`${window.location.origin}/#/connections`)}` : undefined} onClick={(e) => { if (!c.configured) { e.preventDefault(); toast('Add the credentials to .env and restart first (see setup).', 'error'); } }}>Connect {name}</a>
          )}
        </div>
      </div>
    );
  };
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 980}}>
      <h1>Connections</h1>
      <p className="dim mt8">Official OAuth integrations. Tokens are encrypted on this machine (AES-256-GCM) and never sent to the browser. Publishing always requires your explicit confirmation.</p>
      <div className="col gap16 mt24">
        {card('youtube', 'YouTube', <Youtube size={22} color="#fff" />, '#e62117', 'Upload Shorts and videos with the YouTube Data API (private, unlisted or public), set thumbnails, and pull YouTube Analytics (views, average % viewed, shares) into the Trend Lab.')}
        {card('instagram', 'Instagram', <Instagram size={22} color="#fff" />, 'linear-gradient(135deg,#f58529,#dd2a7b,#8134af)', 'Publish Reels to an Instagram professional account via the Instagram API with Instagram Login, and pull Reel insights (views, reach, saves, shares, average watch time).')}
      </div>
      <div className="card mt24 row gap12" style={{alignItems: 'flex-start'}}>
        <ShieldCheck size={20} color="var(--ok)" />
        <div className="dim" style={{fontSize: 12.5}}>
          <b>What this app will and won’t do.</b> It uses only official, documented APIs with the permissions you grant. It never scrapes platforms, never downloads other people’s videos from YouTube or Instagram, and never posts without you typing a confirmation. A post is shown as published only after the platform returns its id. Without a connection, every export, caption and post detail is still ready to download or copy.
        </div>
      </div>
    </div></div>
  );
}

export function StoragePage() {
  const {data, reload} = useFetch<any>('/api/storage');
  if (!data) return <div className="page muted">Loading…</div>;
  return (
    <div className="page"><div className="page-inner" style={{maxWidth: 980}}>
      <h1>Storage & privacy</h1>
      <p className="dim mt8">Everything — media, analyses, projects, renders, analytics and encrypted tokens — lives in <span className="mono">{data.dataDir}</span> on this machine.</p>
      <div className="stats mt16" style={{gridTemplateColumns: 'repeat(5, 1fr)'}}>
        {[['Total', data.total], ['Media & analysis', data.media], ['Renders', data.renders], ['Projects', data.projects], ['Cache', data.cache]].map(([k, v]) => <div key={k} className="stat"><div className="k">{k}</div><div className="v" style={{fontSize: 17}}>{bytes(v)}</div></div>)}
      </div>
      <div className="card mt16">
        <div className="row between"><h3>Media files</h3><button className="btn sm" onClick={async () => { await post('/api/storage/clear-cache'); reload(); toast('Cache cleared'); }}>Clear render cache</button></div>
        <table className="t mt12">
          <thead><tr><th>Name</th><th>Origin</th><th>Size</th><th /></tr></thead>
          <tbody>{data.assets.map((a: any) => (
            <tr key={a.id}><td>{a.name}</td><td className="muted">{a.origin}</td><td className="mono">{bytes(a.size)}</td>
              <td><button className="btn sm ghost danger" onClick={async () => {
                if (!confirm(`Permanently delete “${a.name}”, its proxy, analysis and transcript?`)) return;
                try { await del(`/api/assets/${a.id}`); } catch (e) { if (confirm(`${(e as Error).message}\n\nDelete anyway?`)) await del(`/api/assets/${a.id}?force=1`); else return; }
                reload();
              }}><Trash2 size={12} /></button></td></tr>
          ))}</tbody>
        </table>
      </div>
      <div className="card mt16" style={{borderColor: 'rgba(248,113,113,.35)'}}>
        <h3 style={{color: 'var(--bad)'}}>Delete everything</h3>
        <p className="dim mt8">Removes all media, projects, recipes, renders, analytics, and disconnects accounts. This cannot be undone.</p>
        <button className="btn danger mt12" onClick={async () => {
          const typed = prompt('Type DELETE EVERYTHING to confirm');
          if (typed !== 'DELETE EVERYTHING') return;
          try { await post('/api/storage/purge', {confirm: typed}); toast('All data deleted'); reload(); } catch (e) { toastError(e); }
        }}><HardDrive size={14} /> Delete all data</button>
      </div>
    </div></div>
  );
}
