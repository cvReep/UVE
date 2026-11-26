// Small in-process job queue with progress events (streamed to the UI over SSE).
import {EventEmitter} from 'node:events';
import {spawn} from 'node:child_process';
import {config} from './config';
import {uid} from '../shared/timeline';

export interface Job {
  id: string;
  kind: string;
  label: string;
  state: 'queued' | 'running' | 'done' | 'error';
  progress: number;
  stage: string;
  error?: string;
  result?: unknown;
  ref?: Record<string, string>;
  createdAt: string;
  finishedAt?: string;
}

export const events = new EventEmitter();
events.setMaxListeners(100);

const jobs = new Map<string, Job>();
const queue: {job: Job; run: (j: JobCtx) => Promise<unknown>; lane: string}[] = [];
const running = new Map<string, number>();
const LANES: Record<string, number> = {media: 2, render: 1, default: 2};

export interface JobCtx {
  job: Job;
  progress(p: number, stage?: string): void;
}

export function emit(type: string, payload: unknown) {
  events.emit('event', {type, payload});
}

export function enqueue(kind: string, label: string, run: (ctx: JobCtx) => Promise<unknown>, opts: {lane?: string; ref?: Record<string, string>} = {}): Job {
  const job: Job = {id: uid('job'), kind, label, state: 'queued', progress: 0, stage: 'queued', createdAt: new Date().toISOString(), ref: opts.ref};
  jobs.set(job.id, job);
  queue.push({job, run, lane: opts.lane ?? 'default'});
  emit('job', job);
  pump();
  return job;
}

function pump() {
  for (let i = 0; i < queue.length; i++) {
    const {job, run, lane} = queue[i];
    if ((running.get(lane) ?? 0) >= (LANES[lane] ?? 1)) continue;
    queue.splice(i, 1);
    i--;
    running.set(lane, (running.get(lane) ?? 0) + 1);
    job.state = 'running';
    job.stage = 'starting';
    emit('job', job);
    let last = 0;
    const ctx: JobCtx = {
      job,
      progress(p, stage) {
        job.progress = Math.max(0, Math.min(1, p));
        if (stage) job.stage = stage;
        const now = Date.now();
        if (now - last > 200 || p >= 1) { last = now; emit('job', job); }
      },
    };
    run(ctx)
      .then((result) => { job.state = 'done'; job.progress = 1; job.stage = 'done'; job.result = result; })
      .catch((err: Error) => { job.state = 'error'; job.error = err?.message ?? String(err); job.stage = 'failed'; console.error(`[job ${job.kind}]`, err); })
      .finally(() => {
        job.finishedAt = new Date().toISOString();
        running.set(lane, (running.get(lane) ?? 1) - 1);
        emit('job', job);
        pump();
      });
  }
}

export const getJob = (id: string) => jobs.get(id);
export const listJobs = () => [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100);

export function waitForJob(id: string): Promise<Job> {
  return new Promise((resolve) => {
    const check = () => {
      const j = jobs.get(id);
      if (j && (j.state === 'done' || j.state === 'error')) { events.off('event', onEvent); resolve(j); return true; }
      return false;
    };
    const onEvent = () => check();
    if (!check()) events.on('event', onEvent);
  });
}

/** Run the Python worker, forwarding PROGRESS lines. Resolves with stdout (minus progress lines). */
export function runWorker(args: string[], onProgress?: (p: number, stage: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.python, [config.workerScript, ...args], {
      env: {...process.env, UVE_WHISPER_MODEL: config.whisperModel, PYTHONUNBUFFERED: '1'},
    });
    let out = '';
    let err = '';
    let buf = '';
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.startsWith('PROGRESS ')) {
          try { const p = JSON.parse(line.slice(9)); onProgress?.(p.p, p.stage); } catch { /* ignore */ }
        } else out += line + '\n';
      }
    });
    child.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      out += buf;
      if (code === 0) resolve(out.trim());
      else reject(new Error(`worker ${args[0]} failed (${code}): ${err.split('\n').filter((l) => l && !l.includes('WARN')).slice(-4).join(' | ')}`));
    });
  });
}
