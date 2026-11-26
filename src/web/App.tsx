import React, {useEffect, useState} from 'react';
import {Clapperboard, FolderOpen, Library, LineChart, Link2, HardDrive, HelpCircle} from 'lucide-react';
import {Toasts} from './components/ui';
import {Home} from './components/Home';
import {Workspace} from './components/Workspace';
import {LibraryPage} from './components/Analyze';
import {TrendLab} from './components/TrendLab';
import {Connections, StoragePage} from './components/Connections';
import {cx} from './lib/util';

function useHash() {
  const [hash, setHash] = useState(window.location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(window.location.hash || '#/');
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

export function App() {
  const hash = useHash();
  const [path, query] = hash.slice(1).split('?');
  const parts = path.split('/').filter(Boolean);
  const params = new URLSearchParams(query ?? '');
  let page: React.ReactNode;
  if (parts[0] === 'p' && parts[1]) page = <Workspace key={parts[1]} projectId={parts[1]} tab={parts[2] ?? 'edit'} />;
  else if (parts[0] === 'library') page = <LibraryPage focus={parts[1]} />;
  else if (parts[0] === 'trends') page = <TrendLab />;
  else if (parts[0] === 'connections') page = <Connections params={params} />;
  else if (parts[0] === 'storage') page = <StoragePage />;
  else page = <Home />;
  const nav = [
    {href: '#/', icon: <FolderOpen size={19} />, label: 'Projects', on: !parts[0] || parts[0] === 'p'},
    {href: '#/library', icon: <Library size={19} />, label: 'Reference library & analysis', on: parts[0] === 'library'},
    {href: '#/trends', icon: <LineChart size={19} />, label: 'Trend Lab', on: parts[0] === 'trends'},
    {href: '#/connections', icon: <Link2 size={19} />, label: 'Connections & publishing', on: parts[0] === 'connections'},
  ];
  return (
    <div className="shell">
      <nav className="rail">
        <a href="#/" className="logo" style={{width: 34, height: 34}} title="Ultimate Video Editor"><Clapperboard size={18} /></a>
        {nav.map((n) => <a key={n.href} href={n.href} className={cx(n.on && 'on')}>{n.icon}<span className="tip">{n.label}</span></a>)}
        <div className="spacer" />
        <a href="#/storage" className={cx(parts[0] === 'storage' && 'on')}><HardDrive size={18} /><span className="tip">Storage & privacy</span></a>
        <a href="https://github.com" onClick={(e) => { e.preventDefault(); window.dispatchEvent(new CustomEvent('uve-help')); }}><HelpCircle size={18} /><span className="tip">Keyboard shortcuts (?)</span></a>
      </nav>
      <main className="main">{page}</main>
      <Toasts />
    </div>
  );
}
