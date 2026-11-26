export const tc = (t: number, fps = 30) => {
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const fr = Math.floor((s - Math.floor(s)) * fps + 1e-6);
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}:${String(fr).padStart(2, '0')}`;
};
export const secs = (t: number) => `${t < 10 ? t.toFixed(1) : Math.round(t)} s`;
export const dur = (t: number) => {
  const m = Math.floor(t / 60);
  const s = Math.round(t % 60);
  return m ? `${m}:${String(s).padStart(2, '0')}` : `0:${String(s).padStart(2, '0')}`;
};
export const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n > 1e3 ? `${(n / 1e3).toFixed(0)} KB` : `${n} B`);
export const ago = (iso: string) => {
  const d = (Date.now() - new Date(iso).getTime()) / 1000;
  if (d < 60) return 'just now';
  if (d < 3600) return `${Math.floor(d / 60)} min ago`;
  if (d < 86400) return `${Math.floor(d / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
};
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');

export const PROV_LABEL: Record<string, string> = {
  'user-file': 'Your file', reference: 'Reference', analytics: 'Measured analytics', model: 'Claude suggestion',
  heuristic: 'Engine suggestion', human: 'Your edit', 'generated-asset': 'Generated (original)', placeholder: 'Placeholder',
};

export function navigate(hash: string) { window.location.hash = hash; }
