// Editor state: project, active cut, undo/redo history, selection, transport,
// and debounced autosave. Every timeline change goes through `apply` (one undo
// step) or a gesture (begin → live updates → end = one undo step).
import {create} from 'zustand';
import type {Asset, Cut, Project, Transcript} from '../../shared/types';
import type {AssetLookup} from '../../shared/timeline';
import {get, put} from '../lib/api';

interface History {past: Cut[]; future: Cut[]}

interface EditorState {
  project: Project | null;
  assets: Record<string, Asset>;
  transcripts: Record<string, Transcript | null>;
  history: Record<string, History>;
  selection: string[];
  playhead: number;
  playing: boolean;
  pps: number;
  ripple: boolean;
  snapping: boolean;
  safeZones: boolean;
  showPlaceholders: boolean;
  range: [number, number] | null;
  dirty: boolean;
  saving: boolean;
  saveError: string | null;
  changeSeq: number;
  gestureBase: Cut | null;
  seekRequest: {t: number; n: number} | null;

  load(projectId: string): Promise<void>;
  refresh(): Promise<void>;
  refreshAssets(): Promise<void>;
  cut(): Cut | null;
  setActiveCut(id: string): void;
  apply(fn: (c: Cut) => Cut): void;
  beginGesture(): void;
  live(fn: (base: Cut) => Cut): void;
  endGesture(): void;
  undo(): void;
  redo(): void;
  patchProject(fn: (p: Project) => Project): void;
  replaceCut(c: Cut): void;
  select(ids: string[]): void;
  seek(t: number): void;
  setPlayhead(t: number): void;
  set(p: Partial<EditorState>): void;
  save(): Promise<void>;
  assetLookup: AssetLookup;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
const HISTORY_LIMIT = 200;

export const useEditor = create<EditorState>((set, getS) => ({
  project: null, assets: {}, transcripts: {}, history: {}, selection: [], playhead: 0, playing: false, pps: 60,
  ripple: false, snapping: true, safeZones: false, showPlaceholders: true, range: null, dirty: false, saving: false, saveError: null,
  changeSeq: 0, gestureBase: null, seekRequest: null,

  async load(projectId) {
    const [project, assets, transcripts] = await Promise.all([
      get<Project>(`/api/projects/${projectId}`), get<Asset[]>(`/api/assets?projectId=${projectId}`), get<Record<string, Transcript | null>>(`/api/projects/${projectId}/transcripts`),
    ]);
    set({project, assets: Object.fromEntries(assets.map((a) => [a.id, a])), transcripts, selection: [], playhead: 0, dirty: false, range: null});
  },

  async refresh() {
    const p = getS().project;
    if (!p) return;
    const server = await get<Project>(`/api/projects/${p.id}`);
    const s = getS();
    if (!s.project || s.project.id !== server.id) return;
    if (!s.dirty && !s.saving) { set({project: server}); return; }
    // Keep local edits; adopt server-only changes (new cuts, renders, publishes).
    const localIds = new Set(s.project.cuts.map((c) => c.id));
    set({project: {
      ...s.project,
      revision: s.project.revision,
      cuts: [...s.project.cuts, ...server.cuts.filter((c) => !localIds.has(c.id))],
      exports: server.exports, publishes: server.publishes, postDrafts: server.postDrafts, variantTests: server.variantTests,
      assetIds: server.assetIds, referenceIds: server.referenceIds,
    }});
  },

  async refreshAssets() {
    const p = getS().project;
    if (!p) return;
    const [assets, transcripts] = await Promise.all([get<Asset[]>(`/api/assets?projectId=${p.id}`), get<Record<string, Transcript | null>>(`/api/projects/${p.id}/transcripts`)]);
    set({assets: Object.fromEntries(assets.map((a) => [a.id, a])), transcripts});
  },

  cut() {
    const p = getS().project;
    if (!p) return null;
    return p.cuts.find((c) => c.id === p.activeCutId) ?? p.cuts[0] ?? null;
  },

  setActiveCut(id) {
    getS().patchProject((p) => ({...p, activeCutId: id}));
    set({selection: [], range: null});
  },

  apply(fn) {
    const cur = getS().cut();
    if (!cur) return;
    const next = fn(cur);
    if (next === cur) return;
    const h = getS().history[cur.id] ?? {past: [], future: []};
    set((s) => ({history: {...s.history, [cur.id]: {past: [...h.past, cur].slice(-HISTORY_LIMIT), future: []}}}));
    getS().replaceCut(next);
  },

  beginGesture() { set({gestureBase: getS().cut()}); },
  live(fn) {
    const base = getS().gestureBase;
    if (!base) return;
    getS().replaceCut(fn(base));
  },
  endGesture() {
    const base = getS().gestureBase;
    const cur = getS().cut();
    set({gestureBase: null});
    if (!base || !cur || base === cur) return;
    const h = getS().history[cur.id] ?? {past: [], future: []};
    set((s) => ({history: {...s.history, [cur.id]: {past: [...h.past, base].slice(-HISTORY_LIMIT), future: []}}}));
  },

  undo() {
    const cur = getS().cut();
    if (!cur) return;
    const h = getS().history[cur.id];
    if (!h?.past.length) return;
    const prev = h.past[h.past.length - 1];
    set((s) => ({history: {...s.history, [cur.id]: {past: h.past.slice(0, -1), future: [cur, ...h.future]}}}));
    getS().replaceCut(prev);
  },
  redo() {
    const cur = getS().cut();
    if (!cur) return;
    const h = getS().history[cur.id];
    if (!h?.future.length) return;
    const next = h.future[0];
    set((s) => ({history: {...s.history, [cur.id]: {past: [...h.past, cur], future: h.future.slice(1)}}}));
    getS().replaceCut(next);
  },

  replaceCut(c) {
    getS().patchProject((p) => ({...p, cuts: p.cuts.map((x) => (x.id === c.id ? c : x))}));
  },

  patchProject(fn) {
    const p = getS().project;
    if (!p) return;
    set((s) => ({project: fn(p), dirty: true, changeSeq: s.changeSeq + 1}));
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void getS().save(); }, 900);
  },

  select(ids) { set({selection: ids}); },
  seek(t) { set((s) => ({playhead: Math.max(0, t), seekRequest: {t: Math.max(0, t), n: (s.seekRequest?.n ?? 0) + 1}})); },
  setPlayhead(t) { set({playhead: t}); },
  set(p) { set(p); },

  async save() {
    const s = getS();
    if (!s.project || s.saving || s.gestureBase) {
      if (s.gestureBase || s.saving) { if (saveTimer) clearTimeout(saveTimer); saveTimer = setTimeout(() => { void getS().save(); }, 700); }
      return;
    }
    const seq = s.changeSeq;
    set({saving: true});
    try {
      const saved = await put<Project>(`/api/projects/${s.project.id}`, s.project);
      const after = getS();
      if (after.changeSeq === seq) set({project: {...saved, activeCutId: after.project?.activeCutId ?? saved.activeCutId}, dirty: false, saveError: null});
      else set({project: {...after.project!, revision: saved.revision}});
    } catch (e) {
      set({saveError: (e as Error).message});
    } finally {
      set({saving: false});
    }
  },

  assetLookup: (id) => {
    const a = getS().assets[id];
    return a ? {duration: a.duration} : undefined;
  },
}));

// Save before the tab closes.
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (useEditor.getState().dirty) { void useEditor.getState().save(); e.preventDefault(); }
  });
}

// Exposed for automated UI checks (scripts/ui-check.cjs) and power users in the console.
if (typeof window !== 'undefined') (window as unknown as {__uve: typeof useEditor}).__uve = useEditor;
