import proj4 from 'proj4';
import type { Camera, Coordinate, Projection } from '../scene';

const definitions = {
  'EPSG:3413': '+proj=stere +lat_0=90 +lat_ts=70 +lon_0=-45 +datum=WGS84 +units=m',
  'EPSG:3031': '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +datum=WGS84 +units=m',
  'EPSG:3338': '+proj=aea +lat_0=50 +lon_0=-154 +lat_1=55 +lat_2=65 +datum=NAD83 +units=m',
  'EPSG:8857': '+proj=eqearth +lon_0=0 +datum=WGS84 +units=m'
};
Object.entries(definitions).forEach(([code, definition]) => proj4.defs(code, definition));
const transforms = new Map<Projection, proj4.Converter>();
function transform(code: Projection) {
  let converter = transforms.get(code);
  if (!converter) {
    converter = proj4('EPSG:4326', code);
    transforms.set(code, converter);
  }
  return converter;
}
export const wrap = (angle: number) => ((angle + 180) % 360 + 360) % 360 - 180;
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export const seams = new Set<Projection>(['EPSG:4326', 'EPSG:3857', 'EPSG:8857']);
export function forward(code: Projection, [lon, lat]: Coordinate): Coordinate {
  const limit = code === 'EPSG:3857' ? 85.0511287798 : 90;
  if (code === 'EPSG:3413') lat = Math.max(-85, lat);
  if (code === 'EPSG:3031') lat = Math.min(85, lat);
  return transform(code).forward([lon, clamp(lat, -limit, limit)]);
}
export function inverse(code: Projection, xy: Coordinate): Coordinate | null {
  const [lon, lat] = transform(code).inverse([...xy]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) > 90.000001) return null;
  const ll: Coordinate = [wrap(lon), clamp(lat, -90, 90)];
  if (seams.has(code)) {
    const check = forward(code, ll);
    const seamMatch = Math.abs(Math.abs(ll[0]) - 180) < .000001 &&
      Math.abs(Math.abs(check[0]) - Math.abs(xy[0])) < .1;
    if ((!seamMatch && Math.abs(check[0] - xy[0]) > .1) || Math.abs(check[1] - xy[1]) > .1) return null;
  }
  return ll;
}
export const overview: Record<Projection, Camera> = {
  'EPSG:3413': { longitude: -45, latitude: 90, scale: 1, bearing: 0 },
  'EPSG:3031': { longitude: 0, latitude: -90, scale: 1, bearing: 0 },
  'EPSG:3338': { longitude: -152, latitude: 63, scale: 1, bearing: 0 },
  'EPSG:4326': { longitude: 0, latitude: 0, scale: 1, bearing: 0 },
  'EPSG:3857': { longitude: 0, latitude: 0, scale: 1, bearing: 0 },
  'EPSG:8857': { longitude: 0, latitude: 0, scale: 1, bearing: 0 }
};
const viewSpan: Record<Projection, number> = {
  'EPSG:3413': 8500000, 'EPSG:3031': 8500000, 'EPSG:3338': 3000000,
  'EPSG:4326': 205, 'EPSG:3857': 42000000, 'EPSG:8857': 19000000
};
export function viewport(code: Projection, camera: Camera, width: number, height: number) {
  const angle = camera.bearing * Math.PI / 180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const scale = height * camera.scale / viewSpan[code];
  const [x0, y0] = forward(code, [camera.longitude, camera.latitude]);
  const a = scale * cos, b = scale * sin, c = scale * sin, d = -scale * cos;
  const x = width / 2 - a * x0 - c * y0, y = height / 2 - b * x0 - d * y0;
  const pixel = ([east, north]: Coordinate): Coordinate => [a * east + c * north + x, b * east + d * north + y];
  return {
    matrix: [a, b, c, d, x, y] as const, scale, pixel,
    project: (coordinate: Coordinate) => pixel(forward(code, coordinate)),
    unproject: ([px, py]: Coordinate) => inverse(code, [
      x0 + ((px - width / 2) * cos + (py - height / 2) * sin) / scale,
      y0 + ((px - width / 2) * sin - (py - height / 2) * cos) / scale
    ])
  };
}

export function unwrapPath(points: Coordinate[]) {
  let previous = points[0]?.[0] ?? 0;
  return points.map(([lon, lat], i): Coordinate => {
    if (i && Math.abs(lon - previous) !== 360) lon = previous + wrap(lon - previous);
    else if (i) lon = previous;
    previous = lon;
    return [lon, lat];
  });
}

export function splitAntimeridian(points: Coordinate[]): Coordinate[][] {
  if (points.length < 2) return [points];
  const result: Coordinate[][] = [[points[0]]];
  for (let i = 1; i < points.length; i++) {
    const [a, latA] = points[i - 1], [b, latB] = points[i];
    if (Math.abs(a - b) > 180) {
      const edge = a >= 0 ? 180 : -180;
      const distance = wrap(b - a);
      const lat = distance ? latA + (latB - latA) * (edge - a) / distance : latA;
      result.at(-1)!.push([edge, lat]);
      result.push([[-edge, lat]]);
    }
    result.at(-1)!.push(points[i]);
  }
  return result;
}
