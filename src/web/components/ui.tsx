import React, {useEffect, useState} from 'react';
import {create} from 'zustand';
import type {Provenance} from '../../shared/types';
import {PROV_LABEL, cx} from '../lib/util';

export function Prov({p, compact}: {p?: Provenance | {source: string; detail?: string; humanEdited?: boolean}; compact?: boolean}) {
  if (!p) return null;
  const label = PROV_LABEL[p.source] ?? p.source;
  return (
    <span className="prov" title={`${label}${p.detail ? ` — ${p.detail}` : ''}${p.humanEdited ? ' · edited by you' : ''}`}>
      <i className={`dot-${p.source}`} />
      {compact ? null : label}
      {p.humanEdited ? <span className="pill" style={{height: 16, fontSize: 10, padding: '0 5px'}}>edited</span> : null}
    </span>
  );
}

export function Modal({title, children, footer, onClose, wide}: {title: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; onClose: () => void; wide?: boolean}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={wide ? {width: 'min(880px, 94vw)'} : undefined} role="dialog" aria-modal>
        <div className="mh"><h2>{title}</h2></div>
        <div className="mb">{children}</div>
        {footer ? <div className="mf">{footer}</div> : null}
      </div>
    </div>
  );
}

interface Toast {id: number; text: string; kind: 'info' | 'error' | 'ok'}
export const useToasts = create<{toasts: Toast[]; push: (text: string, kind?: Toast['kind']) => void; drop: (id: number) => void}>((set) => ({
  toasts: [],
  push: (text, kind = 'info') => {
    const id = Date.now() + Math.random();
    set((s) => ({toasts: [...s.toasts, {id, text, kind}]}));
    setTimeout(() => set((s) => ({toasts: s.toasts.filter((t) => t.id !== id)})), kind === 'error' ? 7000 : 3800);
  },
  drop: (id) => set((s) => ({toasts: s.toasts.filter((t) => t.id !== id)})),
}));
export const toast = (text: string, kind?: Toast['kind']) => useToasts.getState().push(text, kind);
export const toastError = (e: unknown) => toast((e as Error).message ?? String(e), 'error');

export function Toasts() {
  const {toasts, drop} = useToasts();
  return <div className="toasts">{toasts.map((t) => <div key={t.id} className={cx('toast', t.kind)} onClick={() => drop(t.id)}>{t.text}</div>)}</div>;
}

export function Slider({label, value, min, max, step = 0.01, onChange, onCommit, fmt}: {label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; onCommit?: () => void; fmt?: (v: number) => string}) {
  return (
    <div className="slider">
      <span className="dim">{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} onPointerUp={onCommit} onKeyUp={onCommit} onDoubleClick={() => { onChange(min < 0 ? 0 : min); onCommit?.(); }} />
      <span className="v">{fmt ? fmt(value) : value.toFixed(2)}</span>
    </div>
  );
}

export function Seg<T extends string>({value, options, onChange, small}: {value: T; options: {value: T; label: React.ReactNode; title?: string}[]; onChange: (v: T) => void; small?: boolean}) {
  return (
    <div className={cx('seg', small && 'sm')}>
      {options.map((o) => <button key={o.value} title={o.title} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

export function Progress({value}: {value: number}) {
  return <div className="progress"><div style={{width: `${Math.round(value * 100)}%`}} /></div>;
}

export function Field({label, children, hint}: {label: string; children: React.ReactNode; hint?: React.ReactNode}) {
  return <div className="field"><label>{label}</label>{children}{hint ? <span className="muted" style={{fontSize: 11.5}}>{hint}</span> : null}</div>;
}

/** Text input that commits on blur/Enter (keeps typing smooth & creates one undo step). */
export function CommitInput({value, onCommit, className, placeholder, multiline, rows}: {value: string; onCommit: (v: string) => void; className?: string; placeholder?: string; multiline?: boolean; rows?: number}) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v !== value) onCommit(v); };
  if (multiline) return <textarea className={cx('input', className)} rows={rows ?? 3} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} />;
  return <input className={cx('input', className)} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />;
}

export function StatePill({state, label}: {state: string; label?: string}) {
  const cls = state === 'done' || state === 'published' || state === 'pass' ? 'ok' : state === 'error' || state === 'failed' || state === 'fail' ? 'bad' : state === 'running' || state === 'uploading' || state === 'processing' || state === 'warn' ? 'warn' : '';
  return <span className={cx('pill', cls)}>{label ?? state}</span>;
}
