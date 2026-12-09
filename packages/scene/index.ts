import { z } from 'zod';

export const projections = {
  'EPSG:3413': 'Arctic Polar Stereographic',
  'EPSG:3031': 'Antarctic Polar Stereographic',
  'EPSG:3338': 'Alaska Albers',
  'EPSG:4326': 'WGS 84 Geographic',
  'EPSG:3857': 'Web Mercator',
  'EPSG:8857': 'Equal Earth'
} as const;
export const projection = z.enum(Object.keys(projections) as [keyof typeof projections, ...(keyof typeof projections)[]]);
export type Projection = z.infer<typeof projection>;

const longitude = z.number().min(-180).max(180);
const latitude = z.number().min(-90).max(90);
export const coordinate = z.tuple([longitude, latitude]);
export type Coordinate = z.infer<typeof coordinate>;
const id = z.string().min(1).max(150);
const label = z.string().min(1).max(160);
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const unit = z.number().min(0).max(1);
const geoTime = z.number().min(-62135596800000).max(253402300799999);
export const layerKinds = ['line', 'fill', 'label', 'route', 'marker', 'grid', 'circle', 'group'] as const;
export const styleSchema = z.object({
  color, fill: color, opacity: unit, fillOpacity: unit,
  width: z.number().min(0).max(50), size: z.number().min(4).max(120),
  dash: z.boolean(), halo: z.boolean(), reveal: unit
});
export const layerSchema = z.object({
  id, name: label, kind: z.enum(layerKinds), visible: z.boolean(), locked: z.boolean().default(false),
  group: id.optional(), source: z.object({ id, version: id }).optional(),
  points: z.array(coordinate).max(50000).optional(), text: z.string().max(500).optional(),
  showObservationLabel: z.boolean().optional(),
  style: styleSchema
});
export const cameraSchema = z.object({
  longitude, latitude, scale: z.number().min(.025).max(1000), bearing: z.number().min(-360).max(360)
});
export const interpolations = ['hold', 'linear', 'ease-in', 'ease-out', 'ease-in-out'] as const;
export const animationProperty = z.enum(['longitude', 'latitude', 'scale', 'bearing', 'color', 'fill', 'opacity', 'width', 'fillOpacity', 'size', 'reveal', 'geographicTime']);
const track = z.object({
  id, target: id, property: animationProperty,
  interpolation: z.enum(interpolations),
  keys: z.array(z.object({ frame: z.number().int().min(0), value: z.union([z.number(), color]) })).min(1)
});
export const backgroundSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('transparent') }),
  z.object({ type: z.literal('solid'), color }),
  z.object({ type: z.literal('gradient'), color, end: color })
]);
export const shotSchema = z.object({
  id, name: label, width: z.number().int().min(64).max(7680), height: z.number().int().min(64).max(7680),
  rate: z.object({ numerator: z.number().int().min(1).max(120000), denominator: z.number().int().min(1).max(1001) }),
  frames: z.number().int().min(1).max(36000),
  projection, renderer: z.literal('projected'), background: backgroundSchema, camera: cameraSchema,
  geographicTime: geoTime.optional(), layers: z.array(layerSchema).max(500), tracks: z.array(track).max(4000)
});
export type Style = z.infer<typeof styleSchema>;
export type Layer = z.infer<typeof layerSchema>;
export type Camera = z.infer<typeof cameraSchema>;
export type Shot = z.infer<typeof shotSchema>;
export type Track = z.infer<typeof track>;
export type Property = z.infer<typeof animationProperty>;
export type Key = Track['keys'][number];

type Geometry =
  | { type: 'Point'; coordinates: Coordinate }
  | { type: 'MultiPoint' | 'LineString'; coordinates: Coordinate[] }
  | { type: 'MultiLineString' | 'Polygon'; coordinates: Coordinate[][] }
  | { type: 'MultiPolygon'; coordinates: Coordinate[][][] };

const position = z.tuple([longitude, latitude], z.number()).transform(([x, y]): Coordinate => [x, y]);
const geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Point'), coordinates: position }),
  z.object({ type: z.literal('MultiPoint'), coordinates: z.array(position) }),
  z.object({ type: z.literal('LineString'), coordinates: z.array(position).min(2) }),
  z.object({ type: z.literal('MultiLineString'), coordinates: z.array(z.array(position).min(2)) }),
  z.object({ type: z.literal('Polygon'), coordinates: z.array(z.array(position).min(4)).min(1) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(z.array(position).min(4)).min(1)) })
]);
export const geoJSON = z.object({
  type: z.literal('FeatureCollection'),
  features: z.array(z.object({
    type: z.literal('Feature'), geometry: geometry.nullable(),
    properties: z.record(z.string(), z.unknown()).nullish()
  })).max(100000)
});
export type FeatureCollection = z.infer<typeof geoJSON>;
export const geographicSeries = z.object({
  type: z.literal('GeographicSeries'),
  kind: z.enum(['fill', 'line', 'label']),
  credit: z.string().trim().min(1).max(160).optional(),
  observations: z.array(z.object({
    start: z.iso.date(),
    end: z.iso.date(),
    label: z.string().trim().min(1).max(80).optional(),
    data: geoJSON
  })).min(1).max(1000)
}).superRefine((series, ctx) => {
  const allowed = {
    fill: ['Polygon', 'MultiPolygon'],
    line: ['LineString', 'MultiLineString'],
    label: ['Point']
  }[series.kind];
  series.observations.forEach((item, index) => {
    if (item.end <= item.start || (index > 0 && item.start < series.observations[index - 1].end)) {
      ctx.addIssue({ code: 'custom', path: ['observations', index], message: 'Observation intervals must be sorted and non-overlapping, with start before end.' });
    }
    if (item.data.features.some(({ geometry }) => geometry && !allowed.includes(geometry.type))) {
      ctx.addIssue({ code: 'custom', path: ['observations', index, 'data'], message: 'Geometry does not match the series layer kind.' });
    }
  });
});
export const geographicAsset = z.discriminatedUnion('type', [geoJSON, geographicSeries]);
export type GeographicSeries = z.infer<typeof geographicSeries>;
export type GeographicAsset = z.infer<typeof geographicAsset>;
export type Observation = GeographicSeries['observations'][number];

export type { Geometry };
export const projectSchema = z.object({
  schemaVersion: z.literal(1), id, name: label, activeShot: id,
  shots: z.array(shotSchema).min(1).max(50),
  assets: z.record(z.string(), geographicAsset).default({}),
  attribution: z.array(z.string()).default([])
}).superRefine((project, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (!project.shots.some((shot) => shot.id === project.activeShot)) issue(['activeShot'], 'Shot does not exist');
  if (new Set(project.shots.map((shot) => shot.id)).size !== project.shots.length) issue(['shots'], 'Duplicate shot ID');
  project.shots.forEach((shot, shotIndex) => {
    const path = ['shots', shotIndex];
    const layers = new Map(shot.layers.map((layer) => [layer.id, layer]));
    if (layers.size !== shot.layers.length || layers.has('camera') || layers.has('shot')) issue([...path, 'layers'], 'Invalid or duplicate layer ID');
    if (new Set(shot.tracks.map((item) => item.id)).size !== shot.tracks.length ||
        new Set(shot.tracks.map((item) => JSON.stringify([item.target, item.property]))).size !== shot.tracks.length) {
      issue([...path, 'tracks'], 'Duplicate track ID or target property');
    }
    shot.layers.forEach((layer, index) => {
      if (layer.group && (layer.kind === 'group' || layers.get(layer.group)?.kind !== 'group')) issue([...path, 'layers', index], 'Invalid group');
      if (layer.kind === 'route' && (layer.points?.length ?? 0) < 2) issue([...path, 'layers', index], 'Route needs at least two points');
      if (layer.kind === 'marker' && layer.points?.length !== 1) issue([...path, 'layers', index], 'Annotation needs one point');
    });
    shot.tracks.forEach((item, index) => {
      const propertySchema = item.target === 'camera'
        ? cameraSchema.shape[item.property as keyof Camera]
        : item.target === 'shot'
          ? (item.property === 'geographicTime' ? geoTime : undefined)
          : layers.has(item.target) ? styleSchema.shape[item.property as keyof Style] : undefined;
      if (!propertySchema || item.keys.some((key, i) =>
        key.frame >= shot.frames || (i > 0 && key.frame <= item.keys[i - 1].frame) || !propertySchema.safeParse(key.value).success)
      ) issue([...path, 'tracks', index], 'Invalid target or keyframes');
    });
  });
});
export type Project = z.infer<typeof projectSchema>;

export function uid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Some desktop WebViews omit randomUUID on their local app origin.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
export function orderedLayers(layers: Layer[]) {
  const children = new Map<string, Layer[]>();
  for (const layer of layers) {
    if (!layer.group) continue;
    const siblings = children.get(layer.group) ?? [];
    siblings.push(layer);
    children.set(layer.group, siblings);
  }
  return layers.filter((layer) => !layer.group).flatMap((layer) => [layer, ...(children.get(layer.id) ?? [])]);
}
export const makeStyle = (changes: Partial<Style> = {}): Style => ({
  color: '#a8bfc1', fill: '#33454a', opacity: 1, fillOpacity: 1, width: 1.2, size: 15,
  dash: false, halo: true, reveal: 1, ...changes
});
export function makeLayer(name: string, kind: Layer['kind'], options: Partial<Layer> = {}): Layer {
  return { id: uid(), name, kind, visible: true, locked: false, style: makeStyle(), ...options };
}
export const frameRates = [
  { numerator: 24000, denominator: 1001, label: '23.976' },
  { numerator: 24, denominator: 1, label: '24' },
  { numerator: 25, denominator: 1, label: '25' },
  { numerator: 30000, denominator: 1001, label: '29.97' },
  { numerator: 30, denominator: 1, label: '30' },
  { numerator: 50, denominator: 1, label: '50' },
  { numerator: 60000, denominator: 1001, label: '59.94' },
  { numerator: 60, denominator: 1, label: '60' }
];
