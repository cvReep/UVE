import fs from 'node:fs';
import path from 'node:path';
import Fastify, {type FastifyInstance, type FastifyRequest} from 'fastify';
import multipart from '@fastify/multipart';
import fstatic from '@fastify/static';
import {config, dirs, ROOT} from './config';
import {assets, projects, recipes, dirSize, assetDir} from './store';
import {events, listJobs, getJob, runWorker} from './jobs';
import {attachToStub, importStream, importUrl, inspectUrl, processAsset, rebuildBreakdown, ensureSoundLibrary, soundLibrary} from './services/media';
import {createProject, footageFor, generate, getProject, httpError, makePostDraft, mutateProject, preflightFor, reframe, regenerate, retakeThumbnail, saveClientProject, startExport, variants} from './services/projects';
import {presetFor, buildRenderInput} from './services/render';
import {creativeStatus} from './services/creative';
import {trendStore} from './services/trendstore';
import {computeFindings, rowsFromCsv, templateFromFindings} from '../shared/engine/trends';
import {presetRecipes, recipeFromBreakdown} from '../shared/engine/recipe';
import {buildBreakdown} from '../shared/engine/breakdown';
import {STRATEGY_INFO, type StrategyId} from '../shared/engine/firstcut';
import {groupWords, toSrt, deriveWords} from '../shared/captions';
import {transcriptsFor} from './services/render';
import {EXPORT_PRESETS} from '../shared/presets';
import {cancelPublish, confirmPublish, connectionsStatus, disconnect, finishConnect, preparePublish, startConnect, syncAnalytics} from './publish';
import type {Aspect, Platform, Project, Recipe, Transcript} from '../shared/types';
import {uid} from '../shared/timeline';

type Req = FastifyRequest<{Params: Record<string, string>; Querystring: Record<string, string>; Body: Record<string, unknown>}>;

export async function buildApp(opts: {logger?: boolean} = {}): Promise<FastifyInstance> {
  const app = Fastify({logger: opts.logger ?? false, bodyLimit: 64 * 1024 * 1024});
  await app.register(multipart, {limits: {fileSize: 8 * 1024 ** 3, files: 1}});

  const allowedHosts = new Set([`127.0.0.1:${config.port}`, `localhost:${config.port}`, '127.0.0.1:5173', 'localhost:5173', new URL(config.publicBaseUrl).host]);

  // Security: block DNS-rebinding (Host check) and cross-site requests (custom header on mutations).
  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host ?? '';
    if (!allowedHosts.has(host) && !host.startsWith('127.0.0.1') && !host.startsWith('localhost')) return reply.code(403).send({error: 'Host not allowed'});
    if (req.url.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-uve-client'] !== '1') {
      return reply.code(403).send({error: 'Missing X-UVE-Client header (CSRF protection).'});
    }
  });

  // Read-only static media/fonts may be fetched by the local renderer's own origin (Remotion serves its bundle on another localhost port).
  app.addHook('onSend', async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) && (req.url.startsWith('/fonts/') || req.url.startsWith('/media/'))) {
      reply.header('access-control-allow-origin', origin);
      reply.header('vary', 'origin');
    }
  });

  app.setErrorHandler((err: Error & {statusCode?: number; hint?: string; checks?: unknown; needsConnection?: string}, _req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) console.error(err);
    reply.code(status).send({error: err.message, hint: err.hint, checks: err.checks, needsConnection: err.needsConnection});
  });

  // ── Static media, fonts, web app ──
  await app.register(fstatic, {root: path.join(config.dataDir, 'assets'), prefix: '/media/assets/', decorateReply: false, acceptRanges: true, cacheControl: false});
  await app.register(fstatic, {root: dirs.renders, prefix: '/media/renders/', decorateReply: false, acceptRanges: true});
  await app.register(fstatic, {root: config.fontsDir, prefix: '/fonts/', decorateReply: false, maxAge: '7d'});
  const webDist = path.join(ROOT, 'dist', 'web');
  if (fs.existsSync(webDist)) {
    await app.register(fstatic, {root: webDist, prefix: '/', decorateReply: true, wildcard: false});
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api') || req.url.startsWith('/media') ? reply.code(404).send({error: 'Not found'}) : reply.sendFile('index.html')));
  }

  // ── Health & events ──
  app.get('/api/health', async () => {
    let worker: Record<string, string> = {};
    try { worker = JSON.parse(await runWorker(['selftest'])); } catch (e) { worker = {error: (e as Error).message}; }
    return {ok: true, version: '0.1.0', worker, creative: creativeStatus(), connections: connectionsStatus(), renderer: {browser: config.browserExecutable ?? 'remotion-managed'}, strategies: STRATEGY_INFO, presets: EXPORT_PRESETS};
  });

  app.get('/api/events', (req, reply) => {
    reply.raw.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive'});
    reply.raw.write(`event: hello\ndata: {}\n\n`);
    const on = (e: {type: string; payload: unknown}) => reply.raw.write(`event: ${e.type}\ndata: ${JSON.stringify(e.payload)}\n\n`);
    events.on('event', on);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 20000);
    req.raw.on('close', () => { events.off('event', on); clearInterval(ping); });
  });
  app.get('/api/jobs', async () => listJobs());
  app.get('/api/jobs/:id', async (req: Req) => getJob(req.params.id) ?? httpError(404, 'Job not found'));

  // ── Assets ──
  app.get('/api/assets', async (req: Req) => {
    const all = assets.list().sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (req.query.projectId) {
      const p = getProject(req.query.projectId);
      const ids = new Set([...p.assetIds, ...p.referenceIds]);
      return all.filter((a) => ids.has(a.id) || a.tags.includes('library'));
    }
    if (req.query.library) return all.filter((a) => a.tags.includes('library'));
    return all;
  });
  app.get('/api/assets/:id', async (req: Req) => assets.get(req.params.id) ?? httpError(404, 'Asset not found'));

  app.post('/api/assets/upload', async (req, reply) => {
    const file = await (req as unknown as {file: () => Promise<{filename: string; file: NodeJS.ReadableStream; fields: Record<string, {value?: string}>} | undefined>}).file();
    if (!file) throw httpError(400, 'No file');
    const field = (k: string) => file.fields[k]?.value;
    const role = (field('role') ?? 'footage') as 'footage' | 'reference' | 'audio' | 'brand' | 'script';
    if (role === 'reference' && field('rightsConfirmed') !== 'true') throw httpError(400, 'Confirm you own this reference or have permission to analyze it.');
    const asset = await importStream(file.file, file.filename, {origin: role === 'reference' ? 'reference' : 'user-file', role, license: field('license') || undefined, attribution: field('attribution') || undefined});
    const projectId = field('projectId');
    if (projectId) mutateProject(projectId, (d) => { if (role === 'reference') d.referenceIds.push(asset.id); else d.assetIds.push(asset.id); });
    reply.code(201);
    return asset;
  });

  app.post('/api/assets/url/inspect', async (req: Req) => inspectUrl(String(req.body.url ?? '')));
  app.post('/api/assets/url', async (req: Req) => {
    const role = (req.body.role as string) ?? 'reference';
    const res = await importUrl(String(req.body.url ?? ''), {origin: role === 'reference' ? 'reference' : 'user-file', role: role as 'reference', rightsConfirmed: req.body.rightsConfirmed === true, tags: []});
    const a = res.asset ?? res.stub!;
    if (req.body.projectId) mutateProject(String(req.body.projectId), (d) => { if (role === 'reference') d.referenceIds.push(a.id); else d.assetIds.push(a.id); });
    if (req.body.niche || res.info.publishedAt) trendStore.setMeta(a.id, {niche: req.body.niche as string | undefined, publishedAt: res.info.publishedAt, platform: res.info.kind});
    return {...res, asset: a};
  });
  app.post('/api/assets/:id/attach', async (req) => {
    const r = req as unknown as Req & {file: () => Promise<{filename: string; file: NodeJS.ReadableStream; fields: Record<string, {value?: string}>} | undefined>};
    const file = await r.file();
    if (!file) throw httpError(400, 'No file');
    if ((file.fields.rightsConfirmed as {value?: string} | undefined)?.value !== 'true') throw httpError(400, 'Confirm you own this video or have permission to analyze it.');
    return attachToStub(r.params.id, file.file, file.filename);
  });
  app.post('/api/assets/script', async (req: Req) => {
    const text = String(req.body.text ?? '').slice(0, 200_000);
    if (!text.trim()) throw httpError(400, 'Empty script');
    const id = uid('ast');
    fs.mkdirSync(assetDir(id), {recursive: true});
    fs.writeFileSync(path.join(assetDir(id), 'original.txt'), text);
    const a = {id, kind: 'script' as const, name: String(req.body.name ?? 'Script'), originalName: 'script.txt', file: path.join(id, 'original.txt'), url: `/media/assets/${id}/original.txt`, duration: 0, width: 0, height: 0, fps: 0, hasAudio: false, hasVideo: false, size: text.length, createdAt: new Date().toISOString(), origin: 'user-file' as const, tags: ['role:script'], analysis: {state: 'done' as const}, text};
    assets.save(a);
    if (req.body.projectId) mutateProject(String(req.body.projectId), (d) => { d.assetIds.push(id); });
    return a;
  });
  app.patch('/api/assets/:id', async (req: Req) => {
    const allowed = ['name', 'tags', 'license', 'attribution'] as const;
    const patch = Object.fromEntries(Object.entries(req.body).filter(([k]) => (allowed as readonly string[]).includes(k)));
    return assets.update(req.params.id, patch) ?? httpError(404, 'Asset not found');
  });
  app.post('/api/assets/:id/reprocess', async (req: Req) => {
    const a = assets.get(req.params.id) ?? httpError(404, 'Asset not found');
    return processAsset((a as {id: string}).id, (req.body.role as string) ?? ((a as {tags: string[]}).tags.includes('role:reference') ? 'reference' : 'footage'));
  });
  app.delete('/api/assets/:id', async (req: Req) => {
    const id = req.params.id;
    const using = projects.list().filter((p) => p.cuts.some((c) => c.tracks.some((t) => t.items.some((i) => 'assetId' in i && i.assetId === id))));
    if (using.length && req.query.force !== '1') throw httpError(409, `Used in ${using.map((p) => p.name).join(', ')}. Delete anyway to leave missing-media markers.`, {});
    assets.remove(id);
    for (const p of projects.list()) if (p.assetIds.includes(id) || p.referenceIds.includes(id)) mutateProject(p.id, (d) => { d.assetIds = d.assetIds.filter((x) => x !== id); d.referenceIds = d.referenceIds.filter((x) => x !== id); });
    return {deleted: id};
  });
  app.get('/api/assets/:id/analysis', async (req: Req) => assets.analysis(req.params.id) ?? httpError(404, 'No analysis yet'));
  app.put('/api/assets/:id/transcript', async (req: Req) => {
    const raw = assets.analysis(req.params.id) ?? httpError(404, 'No analysis yet');
    const tr = req.body as unknown as Transcript;
    if (!Array.isArray(tr.words)) throw httpError(400, 'words[] required');
    (raw as {transcript: Transcript}).transcript = {...(raw as {transcript: Transcript}).transcript, ...tr, edited: true};
    assets.saveAnalysis(req.params.id, raw as never);
    return {ok: true};
  });
  app.get('/api/assets/:id/breakdown', async (req: Req) => assets.breakdown(req.params.id) ?? rebuildBreakdown(req.params.id) ?? httpError(404, 'Not analyzed yet'));
  app.post('/api/assets/:id/breakdown', async (req: Req) => rebuildBreakdown(req.params.id) ?? httpError(404, 'Not analyzed yet'));

  // ── Recipes ──
  app.get('/api/recipes', async () => [...recipes.list().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), ...presetRecipes()]);
  app.post('/api/recipes/from-reference/:assetId', async (req: Req) => {
    const a = assets.get(req.params.assetId) ?? httpError(404, 'Asset not found');
    const raw = assets.analysis(req.params.assetId) ?? httpError(409, 'Analyze the reference first');
    const b = assets.breakdown(req.params.assetId) ?? buildBreakdown(raw as never, (a as {name: string}).name);
    const asset = a as {id: string; name: string; width: number; height: number; sourceUrl?: string};
    const r = recipeFromBreakdown(b, `${asset.name} recipe`, {width: asset.width, height: asset.height, assetId: asset.id, sourceUrl: asset.sourceUrl});
    recipes.save(r);
    if (req.body?.projectId) mutateProject(String(req.body.projectId), (d) => { d.recipeId = r.id; });
    return r;
  });
  app.post('/api/recipes', async (req: Req) => {
    const r = req.body as unknown as Recipe;
    const copy: Recipe = {...structuredClone(r), id: r.id?.startsWith('preset-') || !r.id ? uid('rcp') : r.id, updatedAt: new Date().toISOString(), createdAt: r.createdAt ?? new Date().toISOString()};
    if (r.id?.startsWith('preset-')) copy.provenance = {source: 'human', detail: `Customized from preset “${r.name}”`};
    recipes.save(copy);
    return copy;
  });
  app.put('/api/recipes/:id', async (req: Req) => {
    if (req.params.id.startsWith('preset-')) throw httpError(400, 'Presets are read-only — save a copy.');
    const r = {...(req.body as unknown as Recipe), id: req.params.id, updatedAt: new Date().toISOString()};
    r.provenance = {...r.provenance, humanEdited: true, editedAt: r.updatedAt};
    recipes.save(r);
    return r;
  });
  app.delete('/api/recipes/:id', async (req: Req) => { recipes.remove(req.params.id); return {deleted: req.params.id}; });

  // ── Projects ──
  app.get('/api/projects', async () => projects.list().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((p) => ({
    id: p.id, name: p.name, updatedAt: p.updatedAt, createdAt: p.createdAt, brief: p.brief, cuts: p.cuts.length, exports: p.exports.filter((e) => e.state === 'done').length,
    thumbnailUrl: p.assetIds.map((id) => assets.get(id)?.thumbnailUrl).find(Boolean),
  })));
  app.post('/api/projects', async (req: Req) => createProject(String(req.body.name ?? ''), (req.body.brief ?? {}) as never));
  app.get('/api/projects/:id', async (req: Req) => getProject(req.params.id));
  app.put('/api/projects/:id', async (req: Req) => saveClientProject(req.params.id, req.body as unknown as Project));
  app.delete('/api/projects/:id', async (req: Req) => {
    const p = getProject(req.params.id);
    if (req.query.purgeMedia === '1') {
      const elsewhere = new Set(projects.list().filter((x) => x.id !== p.id).flatMap((x) => [...x.assetIds, ...x.referenceIds]));
      for (const id of [...p.assetIds, ...p.referenceIds]) if (!elsewhere.has(id)) assets.remove(id);
    }
    fs.rmSync(path.join(dirs.renders, p.id), {recursive: true, force: true});
    projects.remove(p.id);
    return {deleted: p.id};
  });
  app.get('/api/projects/:id/history', async (req: Req) => projects.history(req.params.id));
  app.post('/api/projects/:id/restore/:rev', async (req: Req) => {
    const old = projects.revision(req.params.id, Number(req.params.rev)) ?? httpError(404, 'Revision not found');
    const cur = getProject(req.params.id);
    return saveClientProject(req.params.id, {...(old as Project), revision: cur.revision});
  });
  app.post('/api/projects/:id/assets', async (req: Req) => mutateProject(req.params.id, (d) => {
    const id = String(req.body.assetId);
    if (req.body.role === 'reference') { if (!d.referenceIds.includes(id)) d.referenceIds.push(id); } else if (!d.assetIds.includes(id)) d.assetIds.push(id);
  }));
  app.delete('/api/projects/:id/assets/:assetId', async (req: Req) => mutateProject(req.params.id, (d) => {
    d.assetIds = d.assetIds.filter((x) => x !== req.params.assetId);
    d.referenceIds = d.referenceIds.filter((x) => x !== req.params.assetId);
  }));

  // ── Generation & editing helpers ──
  app.post('/api/projects/:id/generate', async (req: Req) => generate(req.params.id, {strategies: req.body.strategies as StrategyId[] | undefined, recipeId: req.body.recipeId as string | undefined, aspect: req.body.aspect as Aspect | undefined, replace: !!req.body.replace}));
  app.post('/api/projects/:id/cuts/:cutId/regenerate', async (req: Req) => regenerate(req.params.id, req.params.cutId, [Number(req.body.start), Number(req.body.end)], Number(req.body.seed ?? 1)));
  app.post('/api/projects/:id/cuts/:cutId/variants', async (req: Req) => variants(req.params.id, req.params.cutId, Math.min(4, Math.max(2, Number(req.body.count ?? 3)))));
  app.post('/api/projects/:id/cuts/:cutId/reframe', async (req: Req) => reframe(req.params.id, req.params.cutId, req.body.aspect as Aspect));
  app.get('/api/projects/:id/cuts/:cutId/srt', async (req: Req, reply) => {
    const p = getProject(req.params.id);
    const cut = p.cuts.find((c) => c.id === req.params.cutId) ?? httpError(404, 'Cut not found');
    const c = cut as Project['cuts'][number];
    reply.header('content-type', 'application/x-subrip').header('content-disposition', `attachment; filename="${c.name.replace(/[^\w.-]+/g, '_')}.srt"`);
    return toSrt(groupWords(deriveWords(c, transcriptsFor(c)), c.captions.style));
  });
  app.get('/api/projects/:id/transcripts', async (req: Req) => {
    const p = getProject(req.params.id);
    return Object.fromEntries(p.assetIds.map((id) => [id, assets.analysis(id)?.transcript ?? null]));
  });
  app.post('/api/projects/:id/preflight', async (req: Req) => {
    const p = getProject(req.params.id);
    const cut = p.cuts.find((c) => c.id === req.body.cutId) ?? httpError(404, 'Cut not found');
    const preset = presetFor(String(req.body.preset), cut as Project['cuts'][number], req.body.custom as never);
    return {preset, checks: preflightFor(p, cut as Project['cuts'][number], preset)};
  });
  app.post('/api/projects/:id/export', async (req: Req) => startExport(req.params.id, String(req.body.cutId), String(req.body.preset), req.body.custom as never, !!req.body.force));
  app.post('/api/projects/:id/post-drafts', async (req: Req) => makePostDraft(req.params.id, String(req.body.cutId), req.body.platform as Platform));
  app.post('/api/projects/:id/post-drafts/:draftId/thumbnail', async (req: Req) => ({url: await retakeThumbnail(req.params.id, req.params.draftId, Number(req.body.time ?? 1))}));
  app.get('/api/projects/:id/render-input/:cutId', async (req: Req) => {
    const p = getProject(req.params.id);
    const cut = p.cuts.find((c) => c.id === req.params.cutId) ?? httpError(404, 'Cut not found');
    return buildRenderInput(cut as Project['cuts'][number], 'preview');
  });
  app.get('/api/projects/:id/footage-summary', async (req: Req) => footageFor(getProject(req.params.id)).map((f) => ({id: f.asset.id, name: f.asset.name, words: f.analysis?.transcript?.words.length ?? 0, shots: f.analysis?.shots.length ?? 0})));

  // ── Connections & publishing ──
  app.get('/api/connections', async () => connectionsStatus());
  app.get('/api/connections/:platform/start', async (req: Req, reply) => {
    const platform = req.params.platform as 'youtube' | 'instagram';
    if (!['youtube', 'instagram'].includes(platform)) throw httpError(404, 'Unknown platform');
    return reply.redirect(startConnect(platform, String(req.query.returnTo ?? '/#/connections')));
  });
  app.get('/api/connections/:platform/callback', async (req: Req, reply) => {
    const platform = req.params.platform as 'youtube' | 'instagram';
    try {
      const back = await finishConnect(platform, req.query as never);
      return reply.redirect(`${back}${back.includes('?') ? '&' : '?'}connected=${platform}`);
    } catch (e) {
      return reply.redirect(`/#/connections?error=${encodeURIComponent((e as Error).message)}`);
    }
  });
  app.delete('/api/connections/:platform', async (req: Req) => { await disconnect(req.params.platform as 'youtube' | 'instagram'); return connectionsStatus(); });
  app.post('/api/projects/:id/publish/prepare', async (req: Req) => preparePublish(req.params.id, req.body as never));
  app.post('/api/projects/:id/publish/:pubId/confirm', async (req: Req) => confirmPublish(req.params.id, req.params.pubId, req.body as never));
  app.post('/api/projects/:id/publish/:pubId/cancel', async (req: Req) => { cancelPublish(req.params.id, req.params.pubId); return {ok: true}; });

  // ── Library, Trend Lab & analytics ──
  app.get('/api/library', async () => {
    const meta = trendStore.meta();
    return assets.list().filter((a) => a.tags.includes('role:reference') || a.origin === 'reference').sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((a) => ({
      asset: a, meta: meta[a.id] ?? {}, breakdown: assets.breakdown(a.id) ? {summary: assets.breakdown(a.id)!.summary, stats: assets.breakdown(a.id)!.stats} : null,
      metrics: trendStore.metrics().filter((m) => m.matchedAssetId === a.id),
    }));
  });
  app.patch('/api/library/:assetId', async (req: Req) => {
    const meta = trendStore.setMeta(req.params.assetId, {niche: req.body.niche as string | undefined, platform: req.body.platform as string | undefined, publishedAt: req.body.publishedAt as string | undefined, inLibrary: req.body.inLibrary as boolean | undefined});
    if (req.body.metrics && typeof req.body.metrics === 'object') {
      const a = assets.get(req.params.assetId);
      trendStore.addMetrics([{id: uid('m'), title: a?.name, url: a?.sourceUrl, values: req.body.metrics as Record<string, number>, source: 'manual', importedAt: new Date().toISOString(), matchedAssetId: req.params.assetId}]);
    }
    return meta;
  });
  app.get('/api/trends', async (req: Req) => {
    const entries = trendStore.entries();
    const res = computeFindings(entries, {niche: req.query.niche || undefined, platform: req.query.platform || undefined});
    return {...res, entries, niches: [...new Set(entries.map((e) => e.niche).filter(Boolean))], platforms: [...new Set(entries.map((e) => e.platform).filter(Boolean))]};
  });
  app.post('/api/trends/template', async (req: Req) => {
    const entries = trendStore.entries();
    const {findings} = computeFindings(entries, {niche: req.body.niche as string | undefined});
    const pick = findings.filter((f) => (req.body.findingIds as string[] ?? []).includes(f.id));
    if (!pick.length) throw httpError(400, 'Choose at least one finding');
    const base = presetRecipes().find((r) => r.id === req.body.baseRecipeId) ?? recipes.get(String(req.body.baseRecipeId ?? '')) ?? presetRecipes()[0];
    const r = templateFromFindings(pick, String(req.body.name ?? 'Trend template'), base);
    recipes.save(r);
    return r;
  });
  app.get('/api/analytics', async () => trendStore.metrics());
  app.post('/api/analytics/import', async (req: Req) => {
    const csv = String(req.body.csv ?? '');
    const {rows, unknownColumns} = rowsFromCsv(csv, 'csv-import');
    if (req.body.niche) rows.forEach((r) => (r.niche ??= String(req.body.niche)));
    if (!rows.length) throw httpError(400, 'No rows with numeric metrics found. Expected columns like title, url, date, views, average view percentage, shares, saves.');
    trendStore.addMetrics(rows);
    return {imported: rows.length, matched: trendStore.metrics().filter((r) => r.matchedAssetId && rows.some((x) => x.id === r.id)).length, unknownColumns};
  });
  app.post('/api/analytics/sync/:platform', async (req: Req) => {
    const rows = await syncAnalytics(req.params.platform as 'youtube' | 'instagram');
    trendStore.addMetrics(rows);
    return {imported: rows.length};
  });
  app.delete('/api/analytics', async (req: Req) => { trendStore.clearMetrics(req.query.source); return {ok: true}; });

  // ── Storage & deletion controls ──
  app.get('/api/storage', async () => {
    const list = assets.list();
    return {
      dataDir: config.dataDir,
      total: dirSize(config.dataDir),
      media: dirSize(dirs.assets), renders: dirSize(dirs.renders), cache: dirSize(dirs.cache), projects: dirSize(dirs.projects),
      assets: list.map((a) => ({id: a.id, name: a.name, origin: a.origin, size: dirSize(assetDir(a.id))})).sort((a, b) => b.size - a.size),
    };
  });
  app.post('/api/storage/clear-cache', async () => { fs.rmSync(dirs.cache, {recursive: true, force: true}); fs.mkdirSync(dirs.cache, {recursive: true}); return {ok: true}; });
  app.post('/api/storage/purge', async (req: Req) => {
    if (req.body.confirm !== 'DELETE EVERYTHING') throw httpError(400, 'Type DELETE EVERYTHING to confirm.');
    for (const d of [dirs.assets, dirs.projects, dirs.recipes, dirs.renders, dirs.analytics, dirs.cache, dirs.library]) { fs.rmSync(d, {recursive: true, force: true}); fs.mkdirSync(d, {recursive: true}); }
    for (const p of ['youtube', 'instagram'] as const) await disconnect(p).catch(() => null);
    return {ok: true};
  });
  app.post('/api/library/sounds', async () => ensureSoundLibrary());
  app.get('/api/library/sounds', async () => soundLibrary());

  return app;
}
