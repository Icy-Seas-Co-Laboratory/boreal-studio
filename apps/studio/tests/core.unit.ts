import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluate, frameTime, interpolateColor, keyframe, sample } from '../../../packages/animation';
import { forward, inverse, splitAntimeridian, viewport } from '../../../packages/geography/projections';
import { observationAt } from '../../../packages/geography/observations';
import { routeGeometry } from '../../../packages/geography/routes';
import { parseProject, serializeProject } from '../../../packages/project';
import { capabilities } from '../../../packages/renderer';
import { alaskaLocator, drawOn, freshShot, projectFrom } from '../../../packages/scene/examples';
import { geographicSeries, makeLayer, orderedLayers, type Track } from '../../../packages/scene';

describe('authoritative geographic transforms', () => {
  it('places the Arctic pole at the origin and matches PROJ on the standard parallel', () => {
    expect(forward('EPSG:3413', [-45, 90])).toEqual([0, 0]);
    const [x, y] = forward('EPSG:3413', [-45, 70]);
    expect(x).toBeCloseTo(0, 4);
    expect(y).toBeCloseTo(-2187927.649, 3);
    expect(forward('EPSG:3413', [-135, 70])[0]).toBeCloseTo(-2187927.649, 3);
  });
  it('matches PROJ Antarctic and Alaska control points', () => {
    const [x, y] = forward('EPSG:3031', [90, -71]);
    expect(x).toBeCloseTo(2082760.109, 3);
    expect(y).toBeCloseTo(0, 4);
    const alaska = forward('EPSG:3338', [-149.9003, 61.2181]);
    expect(alaska[0]).toBeCloseTo(219349.579, 3);
    expect(alaska[1]).toBeCloseTo(1255301.540, 3);
  });
  it('round-trips a rotated Alaska camera and clips outside Equal Earth', () => {
    const map = viewport('EPSG:3338', { longitude: -150, latitude: 63, scale: 2, bearing: 44 }, 1920, 1080);
    const coordinates = map.unproject(map.project([-147.7, 64.8]))!;
    expect(coordinates[0]).toBeCloseTo(-147.7, 7);
    expect(coordinates[1]).toBeCloseTo(64.8, 7);
    expect(inverse('EPSG:8857', [15e6, 8e6])).toBeNull();
  });
  it('splits wrapped segments without crossing the prime meridian', () => {
    expect(splitAntimeridian([[170, 72], [-170, 76]])).toEqual([
      [[170, 72], [180, 74]], [[-180, 74], [-170, 76]]
    ]);
    expect(splitAntimeridian([[-170, 76], [170, 72]])).toEqual([
      [[-170, 76], [-180, 74]], [[180, 74], [170, 72]]
    ]);
  });
  it('reveals the route by WGS84 geodesic distance across the antimeridian', () => {
    const track = routeGeometry([[179, 70], [-179, 70], [-179, 69]]);
    expect(track.length).toBeGreaterThan(180000);
    expect(track.at(.5).at(-1)![1]).toBeLessThan(70);
    const halfway = routeGeometry([[179, 70], [-179, 70]]).at(.5).at(-1)!;
    expect(Math.abs(halfway[0])).toBeCloseTo(180, 6);
    expect(halfway[1]).toBeGreaterThan(70);
  });
});

describe('deterministic animation', () => {
  it('represents fractional frame rates with integer timestamps', () => {
    expect(frameTime(24, { numerator: 24000, denominator: 1001 })).toEqual({ numerator: 24024, denominator: 24000 });
  });
  it('eases and clamps independently of previous frame evaluation', () => {
    const shot = freshShot();
    keyframe(shot, 'camera', 'scale', 0, 1);
    keyframe(shot, 'camera', 'scale', 60, 2);
    const first = evaluate(shot, 15);
    expect(first.camera.scale).toBeCloseTo(1.15625, 6);
    expect(evaluate(shot, 359).camera.scale).toBe(2);
    expect(evaluate(shot, 15)).toEqual(first);
    expect(shot.camera.scale).toBe(1);
  });
  it('takes the short angular path and interpolates color and hold tracks', () => {
    const track: Track = {
      id: 'key', target: 'camera', property: 'longitude', interpolation: 'linear',
      keys: [{ frame: 0, value: 170 }, { frame: 40, value: -170 }]
    };
    expect(sample(track, 20)).toBe(-180);
    expect(sample({ ...track, interpolation: 'hold' }, 20)).toBe(170);
    expect(interpolateColor('#0000ff', '#ffffff', .5)).toBe('#8080ff');
  });
  it('creates and overwrites frame-aligned reveal keys', () => {
    const shot = freshShot();
    const layer = makeLayer('Route', 'route', { points: [[0, 0], [1, 1]] });
    shot.layers.unshift(layer);
    drawOn(shot, layer, 24, 264);
    expect(evaluate(shot, 144).layers[0].style.reveal).toBe(.5);
    keyframe(shot, layer.id, 'reveal', 264, .8);
    expect(shot.tracks[0].keys).toHaveLength(2);
    expect(evaluate(shot, 264).layers[0].style.reveal).toBe(.8);
  });
  it('stores geographic time on its own timeline track', () => {
    const shot = freshShot();
    keyframe(shot, 'shot', 'geographicTime', 0, 0);
    keyframe(shot, 'shot', 'geographicTime', 200, 86400000);
    expect(evaluate(shot, 100).geographicTime).toBe(43200000);
  });
});

const arcticExpedition = () => parseProject(readFileSync(
  new URL('../../../assets/examples/Arctic Expedition.boreal', import.meta.url), 'utf8'
));

describe('portable projects and renderer capabilities', () => {
  it.each([arcticExpedition, alaskaLocator])('round-trips the %p example with its stable identifiers', (example) => {
    const original = example();
    expect(parseProject(serializeProject(original))).toEqual(original);
  });
  it('migrates the legacy single-shot structure and rejects unknown versions', () => {
    const project = projectFrom(freshShot(), 'Legacy');
    const { id, name, shots, attribution } = project;
    expect(parseProject(JSON.stringify({ schemaVersion: 0, id, name, shot: shots[0], attribution }))).toEqual(project);
    expect(() => parseProject('{"schemaVersion":99}')).toThrow('Unsupported project schema version');
  });
  it('rejects dangling references, illegal key values and duplicate keys', () => {
    const project = arcticExpedition();
    project.shots[0].tracks[0].keys.push({ frame: -1, value: 100 });
    expect(() => serializeProject(project)).toThrow();
    project.shots[0].tracks[0].keys.pop();
    project.activeShot = 'unknown';
    expect(() => parseProject(JSON.stringify(project))).toThrow('Shot does not exist');
  });
  it('keeps group children together and declares planar renderer limitations', () => {
    const group = makeLayer('Group', 'group');
    const child = makeLayer('Child', 'line', { group: group.id });
    const land = makeLayer('Land', 'fill');
    expect(orderedLayers([child, land, group]).map((layer) => layer.name)).toEqual(['Land', 'Group', 'Child']);
    expect(capabilities).toMatchObject({ alpha: true, vector: true, terrain: false, raster: false, pitch: false });
  });
});


describe('geographic observations', () => {
  const january = {
    start: '2024-01-01', end: '2024-02-01', label: 'January 2024',
    data: { type: 'FeatureCollection' as const, features: [] }
  };
  const march = { ...january, start: '2024-03-01', end: '2024-04-01', label: 'March 2024' };
  const parse = (...observations: typeof january[]) => geographicSeries.parse({ type: 'GeographicSeries', kind: 'fill', observations });

  it('selects the UTC interval without substituting an observation in a gap', () => {
    const series = parse(january, march);
    expect(observationAt(series, Date.UTC(2024, 0, 1))).toEqual(january);
    expect(observationAt(series, Date.UTC(2024, 1, 1))).toBeUndefined();
    expect(observationAt(series, Date.UTC(2024, 2, 20))).toEqual(march);
    expect(observationAt(series, Date.UTC(2024, 3, 1))).toBeUndefined();
    expect(observationAt(series)).toBeUndefined();
  });

  it('rejects overlapping and unsorted observations', () => {
    expect(() => parse(january, { ...march, start: '2024-01-31' })).toThrow(/non-overlapping/);
    expect(() => parse(march, january)).toThrow(/sorted/);
    expect(() => parse({ ...january, start: '2024-02-30' })).toThrow();
  });

  it('round-trips imported time series in an ordinary project', () => {
    const project = projectFrom(freshShot(), 'Monthly survey');
    project.assets['["import/ice","1"]'] = parse(january, march);
    expect(parseProject(serializeProject(project))).toEqual(project);
  });

  it('maps each second of the showcase to its corresponding monthly observation', () => {
    const series = geographicSeries.parse(JSON.parse(readFileSync(
      new URL('../static/geography/arctic-sea-ice-2024.json', import.meta.url), 'utf8'
    )));
    const project = parseProject(readFileSync(
      new URL('../../../assets/examples/Arctic Sea Ice 2024.boreal', import.meta.url), 'utf8'
    ));
    const shot = project.shots[0];
    expect(series.observations).toHaveLength(12);
    for (const [month, snapshot] of series.observations.entries()) {
      expect(observationAt(series, evaluate(shot, month * 24).geographicTime)).toBe(snapshot);
      expect(observationAt(series, evaluate(shot, month * 24 + 23).geographicTime)).toBe(snapshot);
      expect(snapshot.data.features.length).toBeGreaterThan(0);
    }
  });
});
