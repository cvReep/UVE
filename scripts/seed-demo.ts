// Seeds the demo project through the real HTTP API (and doubles as an
// end-to-end check): import footage + reference → analyze → breakdown →
// recipe → first cuts → (optionally) export + post draft.
//   npm run demo            # seed only
//   npm run demo -- --export  # seed + render an Instagram Reels export
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = process.env.UVE_API ?? `http://127.0.0.1:${process.env.UVE_PORT ?? 4317}`;
const H = {'x-uve-client': '1'};
const doExport = process.argv.includes('--export');

async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(API + url, {method, headers: {...H, ...(body ? {'content-type': 'application/json'} : {})}, body: body ? JSON.stringify(body) : undefined});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${url} → ${r.status}: ${JSON.stringify(j)}`);
  return j as T;
}

async function upload(file: string, fields: Record<string, string>) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  fd.append('file', new Blob([fs.readFileSync(file)]), path.basename(file));
  const r = await fetch(`${API}/api/assets/upload`, {method: 'POST', headers: H, body: fd});
  const j = await r.json();
  if (!r.ok) throw new Error(`upload ${file}: ${JSON.stringify(j)}`);
  return j;
}

async function waitJobs(filter: (j: any) => boolean, label: string) {
  const t0 = Date.now();
  for (;;) {
    const jobs = (await api<any[]>('GET', '/api/jobs')).filter(filter);
    const active = jobs.filter((j) => j.state === 'queued' || j.state === 'running');
    const failed = jobs.filter((j) => j.state === 'error');
    if (failed.length) throw new Error(`${label} failed: ${failed.map((f) => f.error).join('; ')}`);
    if (!active.length && jobs.length) return jobs;
    process.stdout.write(`\r  ${label}: ${active.map((j) => `${j.label} ${Math.round(j.progress * 100)}% ${j.stage}`).join(' | ')}`.padEnd(140).slice(0, 160));
    if (Date.now() - t0 > 20 * 60_000) throw new Error(`${label} timed out`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

const media = path.join(ROOT, 'samples', 'media');
const footageFile = path.join(media, 'tears-of-steel-casting.mp4');
const refFile = path.join(media, 'big-buck-bunny-trailer.mp4');
if (!fs.existsSync(footageFile) || !fs.existsSync(refFile)) {
  console.error('Sample media missing — run `npm run samples` first.');
  process.exit(1);
}

console.log('▶ Seeding demo project via', API);
const health = await api('GET', '/api/health');
console.log('  worker:', JSON.stringify(health.worker), '· creative:', health.creative.provider);

const project = await api('POST', '/api/projects', {
  name: 'Demo · “We’re done” — dialogue scene',
  brief: {
    title: '', audience: 'Short-drama and film fans on Reels', purpose: 'Turn a raw casting tape into a tight, gripping vertical scene',
    tone: 'Dramatic, a little funny, never cheesy', platform: 'instagram-reels', contentType: 'talking-head', targetDuration: 30,
    references: 'Big Buck Bunny trailer (CC-BY) — for its title-card rhythm and pacing',
    constraints: 'Keep the performances; no gimmicky effects. Captions must stay legible.', ctaText: 'Follow for part two',
    speakerName: 'Tears of Steel', speakerTitle: 'Casting tape · Blender Foundation', brandColor: '#FFD43B',
  },
});
console.log('  project', project.id);

const ref = await upload(refFile, {role: 'reference', rightsConfirmed: 'true', projectId: project.id, license: 'CC-BY 3.0', attribution: 'Big Buck Bunny trailer (CC-BY 3.0) © Blender Foundation | peach.blender.org'});
const foot = await upload(footageFile, {role: 'footage', projectId: project.id, license: 'CC-BY 3.0', attribution: 'Tears of Steel casting (CC-BY 3.0) © Blender Foundation | mango.blender.org'});
await api('PATCH', `/api/library/${ref.id}`, {niche: 'animated film trailers', platform: 'youtube', publishedAt: '2008-05-30T00:00:00Z'});
// Extra library references (not in the project) so the Trend Lab has a set of examples.
const extra: [string, string, string][] = [
  ['sintel-trailer.mp4', 'Sintel trailer (CC-BY 3.0) © Blender Foundation | durian.blender.org', '2010-09-27T00:00:00Z'],
  ['caminandes-3-trailer.mp4', 'Caminandes 3: Llamigos trailer (CC-BY) © Blender Foundation', '2015-12-14T00:00:00Z'],
  ['cosmos-laundromat-trailer.mp4', 'Cosmos Laundromat trailer (CC-BY) © Blender Foundation | gooseberry.blender.org', '2015-05-01T00:00:00Z'],
];
const extraIds: string[] = [];
for (const [file, attribution, date] of extra) {
  const fp = path.join(media, file);
  if (!fs.existsSync(fp)) continue;
  const a = await upload(fp, {role: 'reference', rightsConfirmed: 'true', license: 'CC-BY', attribution});
  await api('PATCH', `/api/library/${a.id}`, {niche: 'animated film trailers', platform: 'youtube', publishedAt: date});
  extraIds.push(a.id);
}
await waitJobs((j) => [ref.id, foot.id, ...extraIds].includes(j.ref?.assetId), 'analysis');
console.log('\n  ✓ analysis complete');

const breakdown = await api('GET', `/api/assets/${ref.id}/breakdown`);
console.log(`  ✓ breakdown: ${breakdown.summary} (${breakdown.insights.length} insights)`);
const recipe = await api('POST', `/api/recipes/from-reference/${ref.id}`, {projectId: project.id});
console.log(`  ✓ recipe: ${recipe.name} (${recipe.sections.length} sections)`);
const trends = await api('GET', '/api/trends');
console.log(`  ✓ Trend Lab: ${trends.findings.length} recurring components across ${trends.n} references`);

const gen = await api('POST', `/api/projects/${project.id}/generate`, {recipeId: recipe.id});
await waitJobs((j) => j.id === gen.id, 'generating');
const p = await api('GET', `/api/projects/${project.id}`);
console.log(`\n  ✓ ${p.cuts.length} cuts: ${p.cuts.map((c: any) => c.name).join(', ')}`);

if (doExport) {
  const cut = p.cuts.find((c: any) => c.strategy === 'hook-first') ?? p.cuts[0];
  const pre = await api('POST', `/api/projects/${project.id}/preflight`, {cutId: cut.id, preset: 'instagram-reels'});
  for (const c of pre.checks) console.log(`    [${c.level}] ${c.title} — ${c.detail.slice(0, 110)}`);
  const exp = await api('POST', `/api/projects/${project.id}/export`, {cutId: cut.id, preset: 'instagram-reels'});
  await waitJobs((j) => j.id === exp.job.id, 'rendering');
  const after = await api('GET', `/api/projects/${project.id}`);
  const rec = after.exports.find((e: any) => e.id === exp.record.id);
  console.log(`\n  ✓ export: ${rec.url} · ${rec.width}×${rec.height} · ${rec.duration?.toFixed(1)} s · ${(rec.size / 1e6).toFixed(1)} MB · ${rec.lufs} LUFS · TP ${rec.truePeak} dBTP`);
  const draft = await api('POST', `/api/projects/${project.id}/post-drafts`, {cutId: cut.id, platform: 'instagram-reels'});
  console.log(`  ✓ post draft (${draft.provenance.source}): “${draft.title}” · ${draft.hashtags.join(' ')}`);
}
console.log(`\nOpen the app → project “${p.name}”.`);
