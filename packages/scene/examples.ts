import { fps, keyframe } from '../animation';
import { overview } from '../geography/projections';
import { makeLayer, makeStyle, uid, type Coordinate, type Layer, type Project, type Shot } from './index';

export function builtin(name: string, dataset: string, kind: Layer['kind'], style: Partial<Layer['style']> = {}) {
  return makeLayer(name, kind, { source: { id: 'natural-earth/' + dataset, version: '5.1.2' }, style: makeStyle(style) });
}

export const presets = {
  'Polar Night': { coast: '#a3b7ae', land: '#374849', route: '#efac56', labels: '#bdcdd5', grid: '#87aeb9' },
  'Minimal White': { coast: '#ffffff', land: '#000000', route: '#ffffff', labels: '#ffffff', grid: '#b6c9d1' },
  'Minimal Amber': { coast: '#edc392', land: '#000000', route: '#ffb354', labels: '#ffecd8', grid: '#a98660' },
  'Arctic Ocean': { coast: '#86bac5', land: '#274656', route: '#f0b165', labels: '#a6e1ea', grid: '#7cb8c4' },
  'Expedition': { coast: '#d0b194', land: '#5f4d45', route: '#ffaf50', labels: '#f4dfc9', grid: '#aa9682' }
};
export function applyPreset(shot: Shot, mode: keyof typeof presets) {
  const colors = presets[mode];
  shot.background = { type: 'transparent' };
  for (const layer of shot.layers) {
    if (layer.locked || layer.kind === 'group') continue;
    if (layer.kind === 'fill') {
      layer.style.fill = colors.land;
      layer.style.fillOpacity = mode.startsWith('Minimal') ? 0 : 1;
    } else {
      layer.style.color = layer.kind === 'label' ? colors.labels
        : layer.kind === 'circle' || layer.kind === 'grid' ? colors.grid
          : layer.kind === 'route' || layer.kind === 'marker' ? colors.route : colors.coast;
    }
  }
}
export function freshShot(name = 'Untitled shot'): Shot {
  return {
    id: uid(), name, width: 3840, height: 2160, rate: { numerator: 24, denominator: 1 }, frames: 360,
    projection: 'EPSG:3413', renderer: 'projected', background: { type: 'transparent' },
    camera: { ...overview['EPSG:3413'] },
    layers: [
      makeLayer('Geographic labels', 'label', { style: makeStyle({ color: '#ced9db', size: 20 }) }),
      builtin('Coastlines', 'coastlines', 'line', { color: '#a9c6bc', width: 1.25, opacity: .93 }),
      makeLayer('Arctic Circle', 'circle', { style: makeStyle({ color: '#7ea9b3', dash: true, opacity: .75 }) }),
      builtin('Land', 'land', 'fill', { fill: '#36464a', fillOpacity: .9 }),
      makeLayer('Graticule', 'grid', { style: makeStyle({ color: '#79a2ae', opacity: .23, width: .8 }) })
    ],
    tracks: []
  };
}
export function projectFrom(shot: Shot, name: string): Project {
  return { schemaVersion: 1, id: uid(), name, shots: [shot], activeShot: shot.id, assets: {}, attribution: ['Made with Natural Earth'] };
}
export function drawOn(shot: Shot, layer: Layer, from: number, to: number) {
  if (to <= from) throw new Error('The last frame must follow the first frame.');
  layer.style.reveal = 1;
  keyframe(shot, layer.id, 'reveal', from, 0);
  keyframe(shot, layer.id, 'reveal', to, 1);
  shot.tracks.find((track) => track.target === layer.id && track.property === 'reveal')!.interpolation = 'linear';
}
export function arcticExpedition() {
  const shot = freshShot('Arctic Crossing');
  shot.camera.bearing = -20;
  const route = makeLayer('Expedition Route', 'route', {
    points: [[-166, 66], [-156, 72], [-141, 75.7], [-116, 78], [-97, 82], [-72, 81], [-47, 76.4], [-24, 73]],
    style: makeStyle({ color: '#ffc274', width: 3.1 })
  });
  shot.layers.unshift(route);
  drawOn(shot, route, 12, 252);
  keyframe(shot, 'camera', 'scale', 0, 1);
  keyframe(shot, 'camera', 'scale', 148, 1.13);
  keyframe(shot, 'camera', 'scale', 359, 1.02);
  keyframe(shot, 'camera', 'bearing', 0, -22);
  keyframe(shot, 'camera', 'bearing', 359, -7);
  const labels = shot.layers.find((layer) => layer.kind === 'label')!;
  keyframe(shot, labels.id, 'opacity', 0, 0);
  keyframe(shot, labels.id, 'opacity', 34, 1);
  keyframe(shot, labels.id, 'opacity', 320, 1);
  keyframe(shot, labels.id, 'opacity', 359, 0);
  return projectFrom(shot, 'Arctic Expedition');
}
export function alaskaLocator() {
  const shot = freshShot('Alaska Locator');
  shot.projection = 'EPSG:3338';
  shot.camera = { ...overview['EPSG:3338'] };
  shot.frames = Math.round(10 * fps(shot.rate));
  shot.layers = shot.layers.filter((layer) => layer.kind !== 'circle');
  shot.layers.splice(2, 0, builtin('National boundaries', 'boundaries', 'line', { color: '#b6a780', dash: true }),
    builtin('Alaska', 'alaska', 'fill', { fill: '#8a6848', fillOpacity: .86 }));
  const places: [string, Coordinate][] = [['Anchorage', [-149.9003, 61.2181]], ['Fairbanks', [-147.7164, 64.8378]]];
  for (const [name, coordinate] of places) shot.layers.unshift(makeLayer(name, 'marker', {
    points: [coordinate], text: name, style: makeStyle({ color: '#f2b96f', size: 21 })
  }));
  keyframe(shot, 'camera', 'scale', 0, 1);
  keyframe(shot, 'camera', 'scale', shot.frames - 1, 1.62);
  return projectFrom(shot, 'Alaska Locator');
}
