import { Geodesic } from 'geographiclib-geodesic';
import type { Coordinate } from '../scene';

const earth = Geodesic.WGS84;
function segment(a: Coordinate, b: Coordinate) {
  const path = earth.Inverse(a[1], a[0], b[1], b[0]);
  const distance = path.s12 ?? 0;
  return {
    distance,
    at(metres: number): Coordinate {
      if (metres <= 0) return a;
      if (metres >= distance) return b;
      const point = earth.Direct(a[1], a[0], path.azi1 ?? 0, metres);
      return [point.lon2!, point.lat2!];
    }
  };
}
export function routeGeometry(points: Coordinate[]) {
  const segments = points.slice(1).map((point, i) => segment(points[i], point));
  const length = segments.reduce((sum, part) => sum + part.distance, 0);
  const spacing = Math.max(20000, length / 24000);
  return {
    length,
    at(fraction: number): Coordinate[] {
      let remaining = length * fraction;
      if (!points.length) return [];
      const path = [points[0]];
      for (const part of segments) {
        if (remaining <= 0) break;
        const distance = Math.min(remaining, part.distance);
        for (let travelled = spacing; travelled < distance; travelled += spacing) path.push(part.at(travelled));
        path.push(part.at(distance));
        remaining -= distance;
      }
      return path;
    }
  };
}
