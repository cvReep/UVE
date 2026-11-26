import {useEffect, useRef, useState, useCallback} from 'react';

export class ApiError extends Error {
  constructor(message: string, public status: number, public body: Record<string, unknown>) { super(message); }
}

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const r = await fetch(url, {
    method,
    headers: {'x-uve-client': '1', ...(body && !isForm ? {'content-type': 'application/json'} : {})},
    body: body ? (isForm ? (body as FormData) : JSON.stringify(body)) : undefined,
  });
  const text = await r.text();
  let j: any = {};
  try { j = text ? JSON.parse(text) : {}; } catch { j = {raw: text}; }
  if (!r.ok) throw new ApiError(j.error ?? `${r.status} ${r.statusText}`, r.status, j);
  return j as T;
}

export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body?: unknown) => api<T>('POST', url, body ?? {});
export const put = <T = any>(url: string, body?: unknown) => api<T>('PUT', url, body);
export const patch = <T = any>(url: string, body?: unknown) => api<T>('PATCH', url, body);
export const del = <T = any>(url: string) => api<T>('DELETE', url);

// ── Server-sent events ──
type Handler = (type: string, payload: any) => void;
const handlers = new Set<Handler>();
let source: EventSource | null = null;
function ensureSource() {
  if (source) return;
  source = new EventSource('/api/events');
  for (const t of ['job', 'asset', 'project']) source.addEventListener(t, (e) => { const d = JSON.parse((e as MessageEvent).data); handlers.forEach((h) => h(t, d)); });
  source.onerror = () => { source?.close(); source = null; setTimeout(ensureSource, 2000); };
}
export function useEvents(h: Handler) {
  const ref = useRef(h);
  ref.current = h;
  useEffect(() => {
    ensureSource();
    const fn: Handler = (t, p) => ref.current(t, p);
    handlers.add(fn);
    return () => { handlers.delete(fn); };
  }, []);
}

export function useJobs() {
  const [jobs, setJobs] = useState<Record<string, any>>({});
  useEffect(() => { get<any[]>('/api/jobs').then((js) => setJobs(Object.fromEntries(js.map((j) => [j.id, j])))).catch(() => null); }, []);
  useEvents((t, p) => { if (t === 'job') setJobs((s) => ({...s, [p.id]: p})); });
  return jobs;
}

/** Fetch helper with reload. */
export function useFetch<T>(url: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const load = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    try { setData(await get<T>(url)); setError(null); } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [url]);
  useEffect(() => { void load(); }, [load, ...deps]);
  return {data, error, loading, reload: load, setData};
}

export function waitJob(id: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const h: Handler = (t, p) => {
      if (t !== 'job' || p.id !== id) return;
      if (p.state === 'done') { handlers.delete(h); resolve(p); }
      if (p.state === 'error') { handlers.delete(h); reject(new Error(p.error)); }
    };
    ensureSource();
    handlers.add(h);
    get(`/api/jobs/${id}`).then((p) => h('job', p)).catch(() => null);
  });
}
