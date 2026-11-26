import path from 'node:path';
import {dirs} from '../config';
import {assets, readJson, writeJson} from '../store';
import type {LibraryEntry, MetricRow} from '../../shared/engine/trends';

const META = path.join(dirs.analytics, 'library-meta.json');
const METRICS = path.join(dirs.analytics, 'metrics.json');

export interface LibraryMeta {niche?: string; platform?: string; publishedAt?: string; inLibrary?: boolean}

export const trendStore = {
  meta: () => readJson<Record<string, LibraryMeta>>(META) ?? {},
  setMeta(id: string, patch: LibraryMeta) {
    const m = trendStore.meta();
    m[id] = {...m[id], ...patch};
    writeJson(META, m);
    return m[id];
  },
  metrics: () => readJson<MetricRow[]>(METRICS) ?? [],
  addMetrics(rows: MetricRow[]) {
    const all = trendStore.metrics();
    // replace rows from the same source with the same url/title (re-import / re-sync)
    const key = (r: MetricRow) => `${r.source}|${(r.url ?? r.title ?? r.id).toLowerCase()}`;
    const map = new Map(all.map((r) => [key(r), r]));
    for (const r of rows) map.set(key(r), r);
    const next = [...map.values()];
    trendStore.match(next);
    writeJson(METRICS, next);
    return next;
  },
  clearMetrics(source?: string) {
    writeJson(METRICS, source ? trendStore.metrics().filter((r) => r.source !== source) : []);
  },
  /** Link metric rows to library references by URL or title. */
  match(rows: MetricRow[]) {
    const refs = assets.list().filter((a) => a.tags.includes('role:reference') || a.origin === 'reference');
    for (const r of rows) {
      const hit = refs.find((a) => (r.url && a.sourceUrl && normUrl(a.sourceUrl) === normUrl(r.url)) || (r.title && a.name.toLowerCase() === r.title.toLowerCase()));
      if (hit) r.matchedAssetId = hit.id;
    }
  },
  entries(): LibraryEntry[] {
    const meta = trendStore.meta();
    const metrics = trendStore.metrics();
    const out: LibraryEntry[] = [];
    for (const a of assets.list()) {
      if (!(a.tags.includes('role:reference') || a.origin === 'reference')) continue;
      if (meta[a.id]?.inLibrary === false) continue;
      const b = assets.breakdown(a.id);
      if (!b) continue;
      const m = metrics.filter((r) => r.matchedAssetId === a.id).sort((x, y) => y.importedAt.localeCompare(x.importedAt))[0];
      out.push({
        assetId: a.id, name: a.name, sourceUrl: a.sourceUrl, platform: meta[a.id]?.platform, niche: meta[a.id]?.niche,
        publishedAt: meta[a.id]?.publishedAt, addedAt: a.createdAt, origin: a.origin, features: b.features, stats: b.stats,
        metrics: m ? {values: m.values, source: m.source, fetchedAt: m.importedAt} : undefined,
      });
    }
    return out;
  },
};

function normUrl(u: string) {
  try { const x = new URL(u); return (x.hostname.replace(/^www\./, '') + x.pathname.replace(/\/$/, '') + (x.searchParams.get('v') ?? '')).toLowerCase(); } catch { return u.toLowerCase(); }
}
