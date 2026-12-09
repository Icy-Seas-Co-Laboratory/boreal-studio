import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { geographicAsset, type GeographicAsset, type Project } from '../scene';

const entrySchema = z.object({
  id: z.string().min(1), name: z.string().min(1), version: z.string().min(1), category: z.string(),
  kind: z.enum(['line', 'fill', 'label']), temporal: z.boolean().optional(), coverage: z.string(), scale: z.string(), description: z.string(),
  crs: z.literal('EPSG:4326'), license: z.string(), attribution: z.string(), source: z.url(),
  asset: z.string(), bytes: z.number().int().positive().max(20_000_000), sha256: z.string().regex(/^[a-f0-9]{64}$/),
  renderers: z.array(z.literal('projected')), dependencies: z.array(z.string()).length(0)
});
export type CatalogEntry = z.infer<typeof entrySchema> & { url: string };
const manifestSchema = z.object({ schemaVersion: z.literal(1), entries: z.array(entrySchema) });
export const sourceKey = ({ id, version }: { id: string; version: string }) => JSON.stringify([id, version]);
export async function loadCatalog(url: string, signal?: AbortSignal): Promise<CatalogEntry[]> {
  const endpoint = new URL(url, document.baseURI);
  const cache = await globalThis.caches?.open('boreal-catalog-v1').catch(() => undefined);
  let response: Response;
  try {
    response = await fetch(endpoint, { signal });
    if (!response.ok) throw new Error('Catalog returned HTTP ' + response.status);
  } catch (error) {
    signal?.throwIfAborted();
    const cached = await cache?.match(endpoint);
    if (!cached) throw error;
    response = cached;
  }
  const { entries } = manifestSchema.parse(await response.clone().json());
  await cache?.put(endpoint, response.clone()).catch(() => undefined);
  return entries.map((entry) => {
    const url = new URL(entry.asset, response.url || endpoint);
    if (!['http:', 'https:'].includes(url.protocol) && url.origin !== location.origin) {
      throw new Error('Unsupported geographic asset URL.');
    }
    return { ...entry, url: url.href };
  });
}

const memory = new Map<string, Promise<GeographicAsset>>();
const dataCache = 'boreal-geography-v1';
type DownloadOptions = { signal: AbortSignal; progress: (bytes: number) => void };
const memoryKey = (entry: CatalogEntry) => entry.url + '#' + entry.sha256;
function cacheKey(entry: CatalogEntry) {
  const key = new URL(entry.url);
  key.searchParams.set('_boreal', entry.sha256);
  return key.href;
}
const openDataCache = () => globalThis.caches?.open(dataCache).catch(() => undefined);

export async function cachedDatasets(entries: CatalogEntry[]) {
  const cache = await openDataCache();
  if (!cache) return [];
  const keys = new Set((await cache.keys()).map((request) => request.url));
  return entries.filter((entry) => keys.has(cacheKey(entry))).map(sourceKey);
}
export async function clearDatasetCache(entries: CatalogEntry[]) {
  const cache = await openDataCache();
  await Promise.all(entries.map(async (entry) => {
    memory.delete(memoryKey(entry));
    await cache?.delete(cacheKey(entry));
  }));
}
export function dataset(entry: CatalogEntry, options?: DownloadOptions): Promise<GeographicAsset> {
  const key = memoryKey(entry);
  const previous = memory.get(key);
  if (previous) return previous.then((data) => {
    options?.signal.throwIfAborted();
    options?.progress(entry.bytes);
    return data;
  });
  const pending = readDataset(entry, options).catch((error) => {
    if (memory.get(key) === pending) memory.delete(key);
    throw error;
  });
  if (!options) memory.set(key, pending);
  else void pending.then((data) => memory.set(key, Promise.resolve(data)), () => undefined);
  return pending;
}
async function readDataset(entry: CatalogEntry, options?: DownloadOptions) {
  const cache = await openDataCache();
  const key = cacheKey(entry);
  const cached = await cache?.match(key);
  const response = cached ?? await fetch(entry.url, { signal: options?.signal });
  if (!response.ok) throw new Error(entry.name + ' returned HTTP ' + response.status);
  const bytes = new Uint8Array(entry.bytes);
  if (!response.body) throw new Error('Missing asset contents for ' + entry.name);
  const stream = response.body.getReader();
  let received = 0;
  try {
    while (true) {
      options?.signal.throwIfAborted();
      const item = await stream.read();
      if (item.done) break;
      if (received + item.value.length > bytes.length) throw new Error('Size mismatch for ' + entry.name);
      bytes.set(item.value, received);
      received += item.value.length;
      options?.progress(received);
    }
    if (received !== bytes.length || bytesToHex(sha256(bytes)) !== entry.sha256) {
      throw new Error('Checksum mismatch for ' + entry.name);
    }
    const parsed = geographicAsset.parse(JSON.parse(new TextDecoder().decode(bytes)));
    if (parsed.type === 'GeographicSeries' && parsed.kind !== entry.kind) {
      throw new Error(entry.name + ' has a series kind that disagrees with the catalog.');
    }
    if (entry.temporal && parsed.type !== 'GeographicSeries') {
      throw new Error(entry.name + ' is missing its observation series.');
    }
    if (!cached) await cache?.put(key, new Response(bytes)).catch(() => undefined);
    return parsed;
  } catch (error) {
    await stream.cancel().catch(() => undefined);
    if (cached && !options?.signal.aborted) await cache?.delete(key);
    throw error;
  } finally {
    stream.releaseLock();
  }
}
export async function resolveSources(project: Project, entries: CatalogEntry[], shotId = project.activeShot) {
  const shot = project.shots.find((item) => item.id === shotId);
  const catalog = new Map(entries.map((entry) => [sourceKey(entry), entry]));
  const sources = new Map<string, GeographicAsset>();
  const missing = new Set<string>();
  await Promise.all(shot?.layers.map(async (layer) => {
    if (!layer.source) return;
    const key = sourceKey(layer.source);
    const asset = project.assets[key];
    if (asset) { sources.set(key, asset); return; }
    const entry = catalog.get(key);
    try {
      if (!entry) throw new Error('Dataset absent from catalog');
      sources.set(key, await dataset(entry));
    } catch {
      missing.add(layer.name);
    }
  }) ?? []);
  return { sources, missing: [...missing] };
}
