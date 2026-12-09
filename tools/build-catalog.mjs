import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const version = '5.1.2';
const root = new URL('../apps/studio/static/geography/', import.meta.url);
const datasets = [
  ['land', 'Land', 'ne_50m_land', 'fill', 'Physical'],
  ['coastlines', 'Coastlines', 'ne_50m_coastline', 'line', 'Physical'],
  ['lakes', 'Lakes', 'ne_50m_lakes', 'fill', 'Hydrology'],
  ['rivers', 'Rivers', 'ne_50m_rivers_lake_centerlines', 'line', 'Hydrology'],
  ['boundaries', 'National boundaries', 'ne_50m_admin_0_boundary_lines_land', 'line', 'Cultural'],
  ['places', 'Populated places', 'ne_110m_populated_places_simple', 'label', 'Cultural'],
  ['alaska', 'Alaska', 'ne_50m_admin_1_states_provinces_lakes', 'fill', 'Cultural', 'Alaska, USA'],
];
await mkdir(root, { recursive: true });
const entries = await Promise.all(datasets.map(async ([id, name, file, kind, category, coverage = 'Global']) => {
  const filename = id + '.geojson';
  const source = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v' + version + '/geojson/' + file + '.geojson';
  let bytes;
  if (process.argv.includes('--refresh')) {
    const response = await fetch(source);
    if (!response.ok) throw new Error(source + ' returned ' + response.status);
    const data = await response.json();
    const features = data.features.flatMap(({ geometry, properties }) => {
      if (!geometry || (id === 'alaska' && properties.iso_3166_2 !== 'US-AK')) return [];
      const name = properties.NAME ?? properties.name ?? '';
      const rank = properties.SCALERANK ?? properties.scalerank ?? 9;
      return [{ type: 'Feature', geometry, properties: { name, rank } }];
    });
    if (!features.length) throw new Error('No features in ' + id);
    bytes = Buffer.from(JSON.stringify({ type: 'FeatureCollection', features }));
    await writeFile(new URL(filename, root), bytes);
  } else {
    bytes = await readFile(new URL(filename, root));
  }
  return {
    id: 'natural-earth/' + id, name, version, category, kind, coverage,
    description: name + ' from Natural Earth’s global vector collection.',
    scale: file.includes('110m') ? '1:110m' : '1:50m', crs: 'EPSG:4326',
    license: 'Public domain', attribution: 'Made with Natural Earth', source,
    asset: filename, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    renderers: ['projected'], dependencies: []
  };
}));
const iceFile = 'arctic-sea-ice-2024.json';
const ice = await readFile(new URL(iceFile, root));
entries.push({
  id: 'nsidc/g02135-arctic-2024', name: 'Arctic sea ice extent · 2024', version: '4.0',
  category: 'Cryosphere', kind: 'fill', temporal: true, coverage: 'Northern Hemisphere',
  description: 'Twelve monthly sea ice extent polygons, January–December 2024.',
  scale: '25 km source grid', crs: 'EPSG:4326', license: 'NSIDC data citation required',
  attribution: 'Fetterer et al. (2025), Sea Ice Index v4, NSIDC (G02135), doi:10.7265/a98x-0f50',
  source: 'https://nsidc.org/data/g02135/versions/4', asset: iceFile, bytes: ice.length,
  sha256: createHash('sha256').update(ice).digest('hex'), renderers: ['projected'], dependencies: []
});
await writeFile(new URL('catalog.json', root), JSON.stringify({ schemaVersion: 1, entries }, null, 2) + '\n');
