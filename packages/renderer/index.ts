import { intersection, type Polygon } from 'polygon-clipping';
import { evaluate } from '../animation';
import { sourceKey } from '../geography/catalog';
import { observationAt, observationLabel } from '../geography/observations';
import { forward, seams, splitAntimeridian, unwrapPath, viewport } from '../geography/projections';
import { routeGeometry } from '../geography/routes';
import { orderedLayers, type Coordinate, type FeatureCollection, type GeographicAsset, type Geometry, type Layer, type Projection, type Shot } from '../scene';

export const capabilities = { vector: true, alpha: true, geographicAnnotations: true, temporalVector: true, raster: false, terrain: false, pitch: false } as const;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type RenderOptions = { pass?: string; draft?: { route: Coordinate[] }; contextLabels?: boolean };
export interface SceneRenderer {
  readonly capabilities: typeof capabilities;
  render(context: Context, width: number, height: number, shot: Shot, frame: number, options?: RenderOptions): void;
  view(shot: Shot, width: number, height: number): ReturnType<typeof viewport>;
}
const names: Array<[Coordinate, string, boolean?]> = [
  [[-18, 86], 'ARCTIC OCEAN', true], [[-42, 72], 'GREENLAND'], [[-154, 66], 'ALASKA'],
  [[-107, 65], 'CANADA'], [[125, 69], 'SIBERIA'], [[19, 63], 'SCANDINAVIA'],
  [[-25, 81], 'Fram Strait', true], [[15, 74], 'Barents Sea', true], [[-138, 75], 'Beaufort Sea', true],
  [[-170, 73], 'Chukchi Sea', true], [[-60, 66], 'Baffin Bay', true], [[-22, 64], 'Iceland'],
  [[17, 79], 'Svalbard'], [[149, 77], 'East Siberian Sea', true], [[101, 79], 'Kara Sea', true],
  [[-145, 61], 'Gulf of Alaska', true], [[0, -82], 'ANTARCTICA']
];
const ring = (lat: number): Coordinate[] => Array.from({ length: 361 }, (_, index) => [index - 180, lat]);
function grid(code: Projection) {
  const south = code === 'EPSG:3413' ? 35 : code === 'EPSG:3031' ? -90 : -80;
  const north = code === 'EPSG:3031' ? -35 : code === 'EPSG:3413' ? 90 : 80;
  const lines: Coordinate[][] = [];
  for (let latitude = Math.ceil(south / 10) * 10; latitude < north; latitude += 10) lines.push(ring(latitude));
  for (let longitude = -180; longitude < 180; longitude += 15) {
    lines.push(Array.from({ length: north - south + 1 }, (_, index) => [longitude, south + index]));
  }
  return lines;
}
function addPath(path: Path2D, coordinates: Coordinate[], code: Projection, close = false) {
  coordinates.forEach((ll, i) => {
    const [x, y] = forward(code, ll);
    if (i === 0) path.moveTo(x, y);
    else path.lineTo(x, y);
  });
  if (close) path.closePath();
}
function polygons(rings: Coordinate[][], code: Projection): Coordinate[][] {
  if (!seams.has(code) || rings.every((ring) => ring.every(([x], i) => i === 0 || Math.abs(x - ring[i - 1][0]) <= 180))) return rings;
  const exterior = unwrapPath(rings[0]);
  const start = exterior[0][0];
  const holes = rings.slice(1).map((ring) => {
    const hole = unwrapPath(ring);
    const offset = Math.round((start - hole[0][0]) / 360) * 360;
    return hole.map(([x, y]): Coordinate => [x + offset, y]);
  });
  const shifted = [exterior, ...holes] as Polygon;
  const result: Coordinate[][] = [];
  const min = exterior.reduce((value, [x]) => Math.min(value, x), Infinity);
  const max = exterior.reduce((value, [x]) => Math.max(value, x), -Infinity);
  for (let copy = Math.floor((min + 180) / 360); copy <= Math.floor((max + 180) / 360); copy++) {
    const west = copy * 360 - 180, east = west + 360;
    const clipped = intersection(shifted, [[[west, -90], [east, -90], [east, 90], [west, 90], [west, -90]]]);
    for (const polygon of clipped) {
      for (const ring of polygon) result.push(ring.map(([x, y]) => [x - copy * 360, y]));
    }
  }
  return result;
}
function line(path: Path2D, points: Coordinate[], code: Projection) {
  const segments = seams.has(code) ? splitAntimeridian(points) : [points];
  for (const segment of segments) addPath(path, segment, code);
}
function drawable(geometry: Geometry, code: Projection, path: Path2D) {
  switch (geometry.type) {
    case 'LineString': line(path, geometry.coordinates, code); break;
    case 'MultiLineString': geometry.coordinates.forEach((points) => line(path, points, code)); break;
    case 'Polygon': polygons(geometry.coordinates, code).forEach((ring) => addPath(path, ring, code, true)); break;
    case 'MultiPolygon':
      geometry.coordinates.forEach((rings) => polygons(rings, code).forEach((ring) => addPath(path, ring, code, true)));
      break;
  }
}

export function projectedRenderer(sources: Map<string, GeographicAsset>): SceneRenderer {
  const paths = new Map<string, Path2D>();
  const vectorPaths = new WeakMap<FeatureCollection, Map<Projection, Path2D>>();
  const routes = new WeakMap<Coordinate[], ReturnType<typeof routeGeometry>>();
  function getRoute(points: Coordinate[]) {
    let route = routes.get(points);
    if (!route) {
      route = routeGeometry(points);
      routes.set(points, route);
    }
    return route;
  }
  function getPath(code: Projection, layer: Layer, data?: FeatureCollection) {
    if (data) {
      let projected = vectorPaths.get(data);
      if (!projected) {
        projected = new Map();
        vectorPaths.set(data, projected);
      }
      let path = projected.get(code);
      if (!path) {
        path = new Path2D();
        for (const { geometry } of data.features) if (geometry) drawable(geometry, code, path);
        projected.set(code, path);
      }
      return path;
    }
    const key = code + ':' + layer.kind;
    let path = paths.get(key);
    if (!path) {
      path = new Path2D();
      if (layer.kind === 'grid') for (const points of grid(code)) line(path, points, code);
      if (layer.kind === 'circle') line(path, ring(code === 'EPSG:3031' ? -66.5622 : 66.5622), code);
      paths.set(key, path);
    }
    return path;
  }

  return {
    capabilities,
    view: (shot, w, h) => viewport(shot.projection, shot.camera, w, h),
    render(ctx, width, height, shot, frame, options = {}) {
      const scene = evaluate(shot, frame);
      const view = viewport(scene.projection, scene.camera, width, height);
      const unit = height / 1080;
      ctx.clearRect(0, 0, width, height);
      ctx.save();
      const bg = scene.background;
      if (!options.pass && bg.type !== 'transparent') {
        if (bg.type === 'solid') ctx.fillStyle = bg.color;
        else {
          const gradient = ctx.createLinearGradient(0, 0, 0, height);
          gradient.addColorStop(0, bg.color);
          gradient.addColorStop(1, bg.end);
          ctx.fillStyle = gradient;
        }
        ctx.fillRect(0, 0, width, height);
      }
      const groups = new Map(scene.layers.filter((layer) => layer.kind === 'group').map((group) => [group.id, group]));
      const boxes: number[][] = [];
      let dateOverlay: { name: string; date: string; credit?: string } | undefined;
      for (const layer of orderedLayers(scene.layers).reverse()) {
        if (layer.kind === 'group' || !layer.visible) continue;
        const group = layer.group ? groups.get(layer.group) : undefined;
        if (group?.visible === false || (options.pass && layer.id !== options.pass && layer.group !== options.pass)) continue;
        const style = layer.style;
        const opacity = style.opacity * (group?.style.opacity ?? 1);
        const asset = layer.source ? sources.get(sourceKey(layer.source)) : undefined;
        const series = asset?.type === 'GeographicSeries' ? asset : undefined;
        const observation = series ? observationAt(series, scene.geographicTime) : undefined;
        const data = asset?.type === 'FeatureCollection' ? asset : observation?.data;
        if ((layer.source && !data) || (series && series.kind !== layer.kind) || (layer.kind === 'route' && style.reveal <= 0)) continue;
        if (observation && layer.showObservationLabel && opacity > 0) {
          dateOverlay = { name: layer.name, date: observationLabel(observation), credit: series?.credit };
        }
        ctx.save();
        ctx.globalAlpha = opacity;
        ctx.strokeStyle = style.color;
        ctx.fillStyle = style.color;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (layer.kind === 'label' || layer.kind === 'marker') {
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          const points: Array<[Coordinate, string, boolean?]> = layer.kind === 'marker'
            ? [[layer.points![0], layer.text ?? layer.name]]
            : data ? data.features.flatMap(({ geometry, properties }) => {
              if (geometry?.type !== 'Point' || (typeof properties?.rank === 'number' && properties.rank > 6)) return [];
              return [[geometry.coordinates, String(properties?.name ?? '')]];
            }) : names;
          for (const [coordinate, name, ocean] of points) {
            const [x, y] = view.project(coordinate);
            if (x < 8 * unit || y < 8 * unit || x > width - 8 * unit || y > height - 8 * unit) continue;
            const size = style.size * unit;
            const marked = layer.kind === 'marker';
            if (marked || !name) point(ctx, x, y, (marked ? 3.7 : 2.7) * unit, style.color, marked);
            if (!name) continue;
            const regional = !marked && name === name.toUpperCase();
            ctx.font = (ocean && !regional ? 'italic ' : regional ? '600 ' : '500 ') + Math.max(5, size * (regional ? 1.13 : 1)) + 'px ' + (ocean ? 'Georgia' : '"Inter Variable", sans-serif');
            const text = regional ? [...name].join(' ') : name;
            const span = ctx.measureText(text).width / 2 + 4 * unit;
            const labelY = y + (marked ? -size : 0);
            const box = [x - span, labelY - size / 2, x + span, labelY + size / 2];
            if (!marked && boxes.some(([a, b, c, d]) => box[0] < c && box[2] > a && box[1] < d && box[3] > b)) continue;
            boxes.push(box);
            if (style.halo) {
              ctx.strokeStyle = '#11222b';
              ctx.lineWidth = 2.5 * unit;
              ctx.strokeText(text, x, labelY);
            }
            ctx.fillStyle = style.color;
            ctx.globalAlpha = opacity * (ocean && !regional ? .72 : 1);
            ctx.fillText(text, x, labelY);
          }
        } else if (layer.kind === 'route' && layer.points?.length) {
          const path = getRoute(layer.points).at(style.reveal);
          ctx.lineWidth = style.width * unit;
          ctx.setLineDash(style.dash ? [6 * unit, 4 * unit] : []);
          for (const segment of seams.has(scene.projection) ? splitAntimeridian(path) : [path]) {
            ctx.beginPath();
            segment.forEach((ll, index) => {
              const [x, y] = view.project(ll);
              if (index) ctx.lineTo(x, y);
              else ctx.moveTo(x, y);
            });
            if (style.halo) {
              ctx.strokeStyle = '#4b372b';
              ctx.lineWidth += 3 * unit;
              ctx.stroke();
              ctx.lineWidth -= 3 * unit;
              ctx.strokeStyle = style.color;
            }
            if (style.width > 0) ctx.stroke();
          }
          const visible = new Set(path.map((ll) => ll.join(',')));
          for (const coordinate of layer.points) {
            if (visible.has(coordinate.join(','))) point(ctx, ...view.project(coordinate), 2.7 * unit, style.color, false);
          }
          if (style.reveal > 0) point(ctx, ...view.project(path.at(-1)!), 4 * unit, style.color, true);
        } else {
          const path = getPath(scene.projection, layer, data);
          ctx.setTransform(...view.matrix);
          if (layer.kind === 'fill') {
            ctx.fillStyle = style.fill;
            ctx.globalAlpha = opacity * style.fillOpacity;
            ctx.fill(path, 'evenodd');
          } else if (style.width > 0) {
            ctx.lineWidth = style.width * unit / view.scale;
            ctx.setLineDash(style.dash ? [6 * unit / view.scale, 5 * unit / view.scale] : []);
            ctx.stroke(path);
          }
        }
        ctx.restore();
      }
      if (dateOverlay) drawObservation(ctx, width, height, dateOverlay);
      if (options.draft?.route.length) {
        ctx.strokeStyle = '#ffcb83';
        ctx.lineWidth = 2 * unit;
        ctx.setLineDash([7 * unit, 5 * unit]);
        const path = getRoute(options.draft.route).at(1);
        const segments = seams.has(scene.projection) ? splitAntimeridian(path) : [path];
        ctx.beginPath();
        for (const segment of segments) {
          segment.forEach((ll, index) => {
            const [x, y] = view.project(ll);
            if (index) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
          });
        }
        ctx.stroke();
        options.draft.route.forEach((ll) => point(ctx, ...view.project(ll), 4 * unit, '#ffcb83', false));
      }
      ctx.restore();
    }
  };
}

function drawObservation(ctx: Context, width: number, height: number, label: { name: string; date: string; credit?: string }) {
  const scale = Math.min(height / 1080, width / 560);
  const x = 42 * scale;
  const h = (label.credit ? 106 : 83) * scale;
  const y = height - h - 40 * scale;
  const font = '"Inter Variable", sans-serif';
  ctx.save();
  ctx.font = '650 ' + 36 * scale + 'px ' + font;
  let cardWidth = ctx.measureText(label.date).width;
  ctx.font = '600 ' + 16 * scale + 'px ' + font;
  cardWidth = Math.max(cardWidth, ctx.measureText(label.name).width, ctx.measureText(label.credit ?? '').width);
  cardWidth = Math.min(Math.max(cardWidth + 38 * scale, 320 * scale), width - 84 * scale);
  const textWidth = cardWidth - 38 * scale;
  ctx.fillStyle = 'rgba(9,22,32,.88)';
  ctx.fillRect(x, y, cardWidth, h);
  ctx.fillStyle = '#8cdceb';
  ctx.fillRect(x, y, 3 * scale, h);
  ctx.textBaseline = 'top';
  ctx.fillText(label.name, x + 20 * scale, y + 12 * scale, textWidth);
  ctx.fillStyle = '#edf8fc';
  ctx.font = '650 ' + 36 * scale + 'px ' + font;
  ctx.fillText(label.date, x + 20 * scale, y + 34 * scale, textWidth);
  if (label.credit) {
    ctx.fillStyle = '#aebfca';
    ctx.font = '450 ' + 15 * scale + 'px ' + font;
    ctx.fillText(label.credit, x + 20 * scale, y + 80 * scale, textWidth);
  }
  ctx.restore();
}

function point(ctx: Context, x: number, y: number, radius: number, color: string, solid: boolean) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.lineWidth = radius * .5;
  ctx.fillStyle = solid ? color : '#20313b';
  ctx.strokeStyle = color;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}
