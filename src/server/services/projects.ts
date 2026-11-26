import fs from 'node:fs';
import path from 'node:path';
import {dirs} from '../config';
import {assets, projects, recipes} from '../store';
import {enqueue, emit, type Job} from '../jobs';
import {uid} from '../../shared/timeline';
import {DEFAULT_BRIEF, EXPORT_PRESETS, type ExportPreset} from '../../shared/presets';
import type {Aspect, Brief, Cut, ExportRecord, PostDraft, Platform, Project, Recipe} from '../../shared/types';
import {generateCuts, hookVariants, reframeCut, regenerateRange, type StrategyId} from '../../shared/engine/firstcut';
import {buildUnits, bestTakes, type EngineFootage} from '../../shared/engine/units';
import {presetRecipes} from '../../shared/engine/recipe';
import {ensureSoundLibrary} from './media';
import {hookTitles, writePostCopy, creativeStatus} from './creative';
import {buildRenderInput, presetFor, renderCut, renderThumbnail, toRenderAsset} from './render';
import {preflight, checksBlocking} from '../../shared/checks';
import {deriveWords} from '../../shared/captions';
import {transcriptsFor} from './render';
import {trendStore} from './trendstore';
import {bestPostingTime} from '../../shared/engine/trends';

export const httpError = (status: number, message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), {statusCode: status, ...extra});

export function getProject(id: string): Project {
  const p = projects.get(id);
  if (!p) throw httpError(404, 'Project not found');
  return p;
}

export function createProject(name: string, brief: Partial<Brief> = {}): Project {
  const now = new Date().toISOString();
  const p: Project = {
    id: uid('prj'), name: name || 'Untitled project', createdAt: now, updatedAt: now, revision: 1,
    brief: {...DEFAULT_BRIEF, ...brief, title: brief.title ?? ''}, assetIds: [], referenceIds: [], cuts: [], postDrafts: [], exports: [], publishes: [], variantTests: [],
  };
  projects.save(p, {snapshot: false});
  return p;
}

/** Server-side mutation: re-read latest, apply, bump revision, save, notify. */
export function mutateProject(id: string, fn: (p: Project) => void): Project {
  const p = getProject(id);
  fn(p);
  p.revision += 1;
  p.updatedAt = new Date().toISOString();
  projects.save(p);
  emit('project', {id: p.id, revision: p.revision});
  return p;
}

/**
 * Save a client copy. If the server moved on since the client's base revision
 * (e.g. a render finished), merge instead of clobbering: client wins for edits,
 * server keeps cuts/exports/publishes the client never saw.
 */
export function saveClientProject(id: string, client: Project): Project {
  const server = getProject(id);
  let merged: Project = client;
  if (client.revision < server.revision) {
    const base = projects.revision(id, client.revision) ?? server;
    const baseCutIds = new Set(base.cuts.map((c) => c.id));
    const clientCutIds = new Set(client.cuts.map((c) => c.id));
    const newOnServer = server.cuts.filter((c) => !clientCutIds.has(c.id) && !baseCutIds.has(c.id));
    const byId = <T extends {id: string}>(a: T[], b: T[]) => [...new Map([...a, ...b].map((x) => [x.id, x])).values()];
    merged = {
      ...client,
      cuts: [...client.cuts, ...newOnServer],
      exports: byId(client.exports, server.exports),
      publishes: byId(client.publishes, server.publishes),
      postDrafts: byId(server.postDrafts, client.postDrafts),
      variantTests: byId(server.variantTests, client.variantTests),
      assetIds: [...new Set([...client.assetIds, ...server.assetIds.filter((a) => !base.assetIds.includes(a))])],
      referenceIds: [...new Set([...client.referenceIds, ...server.referenceIds.filter((a) => !base.referenceIds.includes(a))])],
    };
  }
  merged.id = id;
  merged.revision = server.revision + 1;
  merged.updatedAt = new Date().toISOString();
  projects.save(merged);
  emit('project', {id, revision: merged.revision});
  return merged;
}

export function footageFor(p: Project): EngineFootage[] {
  return p.assetIds
    .map((id) => assets.get(id))
    .filter((a): a is NonNullable<typeof a> => !!a && (a.kind === 'video' || a.kind === 'image') && a.analysis.state === 'done')
    .map((asset) => ({asset, analysis: assets.analysis(asset.id)}));
}

export function findRecipe(id?: string): Recipe | null {
  if (!id) return null;
  return recipes.get(id) ?? presetRecipes().find((r) => r.id === id) ?? null;
}

async function titlesFor(p: Project, footage: EngineFootage[]) {
  const units = buildUnits(footage);
  const lines = bestTakes(units).filter((u) => u.hasSpeech).sort((a, b) => b.hookScore - a.hookScore).slice(0, 6).map((u) => u.text);
  return hookTitles(lines, p.brief, 3);
}

export function generate(projectId: string, opts: {strategies?: StrategyId[]; recipeId?: string; aspect?: Aspect; replace?: boolean}): Job {
  return enqueue('generate', 'Generate first cuts', async (ctx) => {
    const p = getProject(projectId);
    const footage = footageFor(p);
    if (!footage.length) throw httpError(400, 'Import footage and wait for analysis before generating cuts.');
    const pending = p.assetIds.map((id) => assets.get(id)).filter((a) => a && (a.analysis.state === 'running' || a.analysis.state === 'queued'));
    if (pending.length) throw httpError(409, `Still analyzing ${pending.map((a) => a!.name).join(', ')}.`);
    ctx.progress(0.1, 'loading sound library');
    const sounds = await ensureSoundLibrary();
    ctx.progress(0.3, 'writing hook titles');
    const recipe = findRecipe(opts.recipeId ?? p.recipeId);
    const titles = await titlesFor(p, footage);
    ctx.progress(0.5, 'building cuts');
    const cuts = generateCuts({brief: p.brief, footage, recipe, sounds, strategies: opts.strategies, aspect: opts.aspect, hookTitles: titles.titles, creativeSource: titles.source});
    if (!cuts.length) throw httpError(422, 'Could not build a cut from this footage — check that analysis found speech or shots.');
    const next = mutateProject(projectId, (d) => {
      if (opts.replace) d.cuts = d.cuts.filter((c) => c.provenance.source === 'human');
      d.cuts.push(...cuts);
      d.activeCutId = cuts[0].id;
      if (recipe) d.recipeId = recipe.id;
    });
    return {cutIds: cuts.map((c) => c.id), revision: next.revision, creative: creativeStatus().provider};
  }, {ref: {projectId}});
}

function withCut(p: Project, cutId: string): Cut {
  const c = p.cuts.find((x) => x.id === cutId);
  if (!c) throw httpError(404, 'Cut not found');
  return c;
}

export async function regenerate(projectId: string, cutId: string, range: [number, number], seed: number) {
  const p = getProject(projectId);
  const cut = withCut(p, cutId);
  const footage = footageFor(p);
  const sounds = await ensureSoundLibrary();
  const titles = await titlesFor(p, footage);
  const res = regenerateRange(cut, range, {brief: p.brief, footage, sounds, hookTitles: titles.titles, creativeSource: titles.source}, seed);
  const next = mutateProject(projectId, (d) => { d.cuts = d.cuts.map((c) => (c.id === cutId ? res.cut : c)); });
  return {...res, revision: next.revision};
}

export async function variants(projectId: string, cutId: string, n: number) {
  const p = getProject(projectId);
  withCut(p, cutId);
  const footage = footageFor(p);
  const sounds = await ensureSoundLibrary();
  const titles = await titlesFor(p, footage);
  const vs = hookVariants({brief: p.brief, footage, sounds, hookTitles: titles.titles, creativeSource: titles.source}, n);
  const test = {id: uid('vt'), name: `Hook test · ${new Date().toLocaleDateString()}`, createdAt: new Date().toISOString(), hypothesis: 'A different opening line changes early retention.', cutIds: vs.map((c) => c.id), results: {}};
  const next = mutateProject(projectId, (d) => { d.cuts.push(...vs); d.variantTests.push(test); });
  return {cutIds: vs.map((c) => c.id), test, revision: next.revision};
}

export function reframe(projectId: string, cutId: string, aspect: Aspect) {
  const p = getProject(projectId);
  const cut = withCut(p, cutId);
  const nc = reframeCut(structuredClone(cut), aspect, footageFor(p));
  nc.id = uid('cut');
  nc.name = `${cut.name} · ${aspect}`;
  nc.createdAt = nc.updatedAt = new Date().toISOString();
  const next = mutateProject(projectId, (d) => { d.cuts.push(nc); d.activeCutId = nc.id; });
  return {cutId: nc.id, revision: next.revision};
}

export function preflightFor(p: Project, cut: Cut, preset: ExportPreset) {
  const input = buildRenderInput(cut, 'preview');
  const withMeta: Parameters<typeof preflight>[0]['assets'] = {};
  for (const [id, ra] of Object.entries(input.assets)) {
    const a = assets.get(id)!;
    const exists = !!a.file && fs.existsSync(path.join(dirs.assets, a.file));
    withMeta[id] = {...ra, exists, peakDb: assets.analysis(id)?.audio?.peakDb ?? null, license: a.license && a.origin !== 'generated' ? a.license : undefined};
  }
  for (const t of cut.tracks) for (const it of t.items) if ('assetId' in it && !withMeta[it.assetId]) withMeta[it.assetId] = {id: it.assetId, url: '', width: 0, height: 0, duration: 0, hasAudio: false, kind: 'video', exists: false};
  return preflight({cut, preset, assets: withMeta, words: input.words});
}

export function startExport(projectId: string, cutId: string, presetId: string, custom?: Partial<ExportPreset>, force = false): {job: Job; record: ExportRecord} {
  const p = getProject(projectId);
  const cut = withCut(p, cutId);
  const preset = presetFor(presetId, cut, custom);
  const checks = preflightFor(p, cut, preset);
  if (checksBlocking(checks) && !force) throw httpError(422, 'Pre-export checks failed. Fix the items marked as blocking.', {checks});
  const record: ExportRecord = {id: uid('exp'), cutId, cutName: cut.name, preset: preset.label, createdAt: new Date().toISOString(), state: 'queued', progress: 0};
  mutateProject(projectId, (d) => { d.exports.unshift(record); });
  const job = enqueue('export', `Export ${cut.name} · ${preset.label}`, async (ctx) => {
    const update = (patch: Partial<ExportRecord>) => mutateProject(projectId, (d) => { d.exports = d.exports.map((e) => (e.id === record.id ? {...e, ...patch} : e)); });
    update({state: 'running'});
    try {
      const done = await renderCut(projectId, cut, preset, record, (pr, stage) => ctx.progress(pr, stage));
      update(done);
      return done;
    } catch (e) {
      update({state: 'error', error: (e as Error).message});
      throw e;
    }
  }, {lane: 'render', ref: {projectId, exportId: record.id}});
  return {job, record};
}

export async function makePostDraft(projectId: string, cutId: string, platform: Platform): Promise<PostDraft> {
  const p = getProject(projectId);
  const cut = withCut(p, cutId);
  const words = deriveWords(cut, transcriptsFor(cut));
  const hookTitle = cut.tracks.flatMap((t) => t.items).find((i) => i.type === 'text' && i.template === 'title') as {text: string} | undefined;
  const attribution = [...new Set(cut.tracks.flatMap((t) => t.items).filter((i) => 'assetId' in i).map((i) => assets.get((i as {assetId: string}).assetId)).filter((a) => a?.attribution).map((a) => a!.attribution!))];
  const measured = bestPostingTime(trendStore.metrics());
  const copy = await writePostCopy(platform, p.brief, words, hookTitle?.text ?? p.brief.title, measured, attribution);
  const thumbTime = Math.min(1.2, (hookTitle ? 0.9 : 0.5));
  let thumbnailUrl: string | undefined;
  try { thumbnailUrl = await renderThumbnail(projectId, cut, thumbTime, `thumb_${cut.id}_${platform}`); } catch (e) { console.warn('thumbnail failed', (e as Error).message); }
  const draft: PostDraft = {
    id: uid('post'), platform, cutId, title: copy.title, description: copy.description, caption: copy.caption, hashtags: copy.hashtags,
    thumbnailTime: thumbTime, thumbnailUrl, postingTimeSuggestion: copy.postingTimeSuggestion, postingTimeEvidence: copy.postingTimeEvidence,
    privacy: 'private', provenance: {source: copy.source, detail: copy.source === 'model' ? `Written by ${creativeStatus().model}` : 'Built-in heuristic copywriter'}, updatedAt: new Date().toISOString(),
  };
  mutateProject(projectId, (d) => { d.postDrafts = [draft, ...d.postDrafts.filter((x) => !(x.cutId === cutId && x.platform === platform))]; });
  return draft;
}

export async function retakeThumbnail(projectId: string, draftId: string, time: number) {
  const p = getProject(projectId);
  const draft = p.postDrafts.find((d) => d.id === draftId);
  if (!draft) throw httpError(404, 'Draft not found');
  const cut = withCut(p, draft.cutId);
  const url = await renderThumbnail(projectId, cut, time, `thumb_${cut.id}_${draft.platform}_${Math.round(time * 100)}`);
  mutateProject(projectId, (d) => { d.postDrafts = d.postDrafts.map((x) => (x.id === draftId ? {...x, thumbnailTime: time, thumbnailUrl: url, updatedAt: new Date().toISOString()} : x)); });
  return url;
}

export {EXPORT_PRESETS, toRenderAsset};
