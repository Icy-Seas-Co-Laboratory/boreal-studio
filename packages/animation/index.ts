import type { Key, Layer, Property, Shot, Track } from '../scene';
import { uid } from '../scene';
import { wrap } from '../geography/projections';

export const frameTime = (frame: number, rate: Shot['rate']) => ({ numerator: frame * rate.denominator, denominator: rate.numerator });
export const fps = (rate: Shot['rate']) => rate.numerator / rate.denominator;
export function timecode(frame: number, rate: Shot['rate']) {
  const nominal = Math.round(fps(rate));
  const seconds = Math.floor(frame / nominal);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60, frame % nominal]
    .map((part) => String(part).padStart(2, '0')).join(':');
}
export const cameraProperties = ['longitude', 'latitude', 'scale', 'bearing'] as const;
export function ease(t: number, method: Track['interpolation']): number {
  switch (method) {
    case 'hold': return 0;
    case 'ease-in': return t ** 3;
    case 'ease-out': return 1 - (1 - t) ** 3;
    case 'ease-in-out': return t * t * (3 - 2 * t);
    default: return t;
  }
}
export function interpolateColor(a: string, b: string, t: number) {
  return '#' + [1, 3, 5].map((index) => {
    const from = parseInt(a.slice(index, index + 2), 16);
    const to = parseInt(b.slice(index, index + 2), 16);
    return Math.round(from + (to - from) * t).toString(16).padStart(2, '0');
  }).join('');
}
export function sample(track: Track, frame: number): Key['value'] {
  const keys = track.keys;
  if (frame <= keys[0].frame) return keys[0].value;
  if (frame >= keys.at(-1)!.frame) return keys.at(-1)!.value;
  let start = 0, end = keys.length - 1;
  while (end - start > 1) {
    const mid = (start + end) >> 1;
    if (keys[mid].frame <= frame) start = mid;
    else end = mid;
  }
  const a = keys[start], b = keys[end];
  const t = ease((frame - a.frame) / (b.frame - a.frame), track.interpolation);
  if (typeof a.value === 'string' && typeof b.value === 'string') return interpolateColor(a.value, b.value, t);
  if (typeof a.value !== 'number' || typeof b.value !== 'number') return a.value;
  if (track.property === 'longitude' || track.property === 'bearing') return wrap(a.value + wrap(b.value - a.value) * t);
  return a.value + (b.value - a.value) * t;
}
export function evaluate(shot: Shot, frame: number): Shot {
  const camera = { ...shot.camera };
  const layers = new Map<string, Layer>(shot.layers.map((layer) => [layer.id, layer]));
  const time = Math.min(shot.frames - 1, Math.max(0, frame));
  let geographicTime = shot.geographicTime;
  for (const track of shot.tracks) {
    const value = sample(track, time);
    if (track.target === 'camera') Object.assign(camera, { [track.property]: value });
    else if (track.target === 'shot') geographicTime = Number(value);
    else {
      const source = layers.get(track.target);
      if (source) layers.set(source.id, { ...source, style: { ...source.style, [track.property]: value } });
    }
  }
  return { ...shot, camera, geographicTime, layers: shot.layers.map((layer) => layers.get(layer.id) ?? layer) };
}
export function keyframe(shot: Shot, target: string, property: Property, frame: number, value: Key['value']) {
  let track = shot.tracks.find((item) => item.target === target && item.property === property);
  if (!track) {
    track = { id: uid(), target, property, interpolation: 'ease-in-out', keys: [] };
    shot.tracks.push(track);
  }
  track.keys = [...track.keys.filter((key) => key.frame !== frame), { frame, value }].sort((a, b) => a.frame - b.frame);
}
