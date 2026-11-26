// Plain-JSON storage under data/ — inspectable, portable, easy to back up.
// Writes are atomic (temp file + rename). Projects keep a rolling revision history.
import fs from 'node:fs';
import path from 'node:path';
import {dirs} from './config';
import type {Asset, Breakdown, Project, RawAnalysis, Recipe} from '../shared/types';

export function readJson<T>(file: string): T | null {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return null; }
}

export function writeJson(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

const safeId = (id: string) => {
  if (!/^[A-Za-z0-9_\-]+$/.test(id)) throw Object.assign(new Error('Invalid id'), {statusCode: 400});
  return id;
};

// ── Assets ──
export const assetDir = (id: string) => path.join(dirs.assets, safeId(id));
export const assetFile = (id: string) => path.join(assetDir(id), 'asset.json');

export const assets = {
  get: (id: string) => readJson<Asset>(assetFile(id)),
  save: (a: Asset) => writeJson(assetFile(a.id), a),
  list(): Asset[] {
    if (!fs.existsSync(dirs.assets)) return [];
    return fs.readdirSync(dirs.assets).map((d) => readJson<Asset>(path.join(dirs.assets, d, 'asset.json'))).filter(Boolean) as Asset[];
  },
  remove(id: string) { fs.rmSync(assetDir(id), {recursive: true, force: true}); },
  analysis: (id: string) => readJson<RawAnalysis>(path.join(assetDir(id), 'analysis', 'analysis.json')),
  saveAnalysis: (id: string, a: RawAnalysis) => writeJson(path.join(assetDir(id), 'analysis', 'analysis.json'), a),
  breakdown: (id: string) => readJson<Breakdown>(path.join(assetDir(id), 'breakdown.json')),
  saveBreakdown: (id: string, b: Breakdown) => writeJson(path.join(assetDir(id), 'breakdown.json'), b),
  update(id: string, patch: Partial<Asset> | ((a: Asset) => void)) {
    const a = assets.get(id);
    if (!a) return null;
    if (typeof patch === 'function') patch(a); else Object.assign(a, patch);
    assets.save(a);
    return a;
  },
};

// ── Projects (with revision history) ──
const projectFile = (id: string) => path.join(dirs.projects, `${safeId(id)}.json`);
const historyDir = (id: string) => path.join(dirs.projects, `${safeId(id)}.history`);
const HISTORY_KEEP = 40;

export const projects = {
  get: (id: string) => readJson<Project>(projectFile(id)),
  list(): Project[] {
    return fs.readdirSync(dirs.projects).filter((f) => f.endsWith('.json')).map((f) => readJson<Project>(path.join(dirs.projects, f))).filter(Boolean) as Project[];
  },
  save(p: Project, opts: {snapshot?: boolean} = {}) {
    const prev = projects.get(p.id);
    if (prev && opts.snapshot !== false) {
      fs.mkdirSync(historyDir(p.id), {recursive: true});
      writeJson(path.join(historyDir(p.id), `${String(prev.revision).padStart(6, '0')}.json`), prev);
      const files = fs.readdirSync(historyDir(p.id)).sort();
      for (const f of files.slice(0, Math.max(0, files.length - HISTORY_KEEP))) fs.rmSync(path.join(historyDir(p.id), f));
    }
    writeJson(projectFile(p.id), p);
  },
  history(id: string): {revision: number; updatedAt: string; cuts: number}[] {
    const d = historyDir(id);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).sort().reverse().map((f) => {
      const p = readJson<Project>(path.join(d, f));
      return p ? {revision: p.revision, updatedAt: p.updatedAt, cuts: p.cuts.length} : null;
    }).filter(Boolean) as {revision: number; updatedAt: string; cuts: number}[];
  },
  revision: (id: string, rev: number) => readJson<Project>(path.join(historyDir(id), `${String(rev).padStart(6, '0')}.json`)),
  remove(id: string) {
    fs.rmSync(projectFile(id), {force: true});
    fs.rmSync(historyDir(id), {recursive: true, force: true});
  },
};

// ── Recipes ──
const recipeFile = (id: string) => path.join(dirs.recipes, `${safeId(id)}.json`);
export const recipes = {
  get: (id: string) => readJson<Recipe>(recipeFile(id)),
  save: (r: Recipe) => writeJson(recipeFile(r.id), r),
  list(): Recipe[] {
    return fs.readdirSync(dirs.recipes).filter((f) => f.endsWith('.json')).map((f) => readJson<Recipe>(path.join(dirs.recipes, f))).filter(Boolean) as Recipe[];
  },
  remove: (id: string) => fs.rmSync(recipeFile(id), {force: true}),
};

export function dirSize(p: string): number {
  if (!fs.existsSync(p)) return 0;
  const st = fs.statSync(p);
  if (st.isFile()) return st.size;
  return fs.readdirSync(p).reduce((s, f) => s + dirSize(path.join(p, f)), 0);
}
