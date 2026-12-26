import { describe, expect, it } from 'vitest';
import { Areas, NearLines } from '../src/run/near.ts';
import { type RunCell, type RunWay, rateRunning, toAround } from '../src/run/run.ts';

// Around 21°N: 0.001° of latitude is ~111 m, of longitude ~104 m.
const way = (id: string, coords: [number, number][], highway = 'footway'): RunWay => ({ id, name: '', highway, surface: '', lit: '', coords });
const long = (lon: number, lat: number, km: number): [number, number][] => Array.from({ length: 11 }, (_, i) => [lon, lat + (i / 10) * (km / 111.32)]);

it('finds lines by distance and areas with holes', () => {
  const n = new NearLines();
  n.add([[106, 21], [106, 21.01]], 'River');
  expect(n.find([106.0003, 21.005], 40)).toBe('River');
  expect(n.find([106.001, 21.005], 40)).toBeNull();
  const a = new Areas();
  a.add([[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]], [[0.004, 0.004], [0.006, 0.004], [0.006, 0.006], [0.004, 0.006], [0.004, 0.004]]], 'Park');
  expect(a.find([0.002, 0.002])).toBe('Park');
  expect(a.find([0.005, 0.005])).toBeNull();
});

describe('rateRunning', () => {
  const lake = { kind: 'water' as const, name: 'West Lake', lines: [long(106.0002, 21, 4)], polygons: [] };
  const road = { kind: 'busy' as const, name: 'Ring road', lines: [long(106.1001, 21, 4)], polygons: [] };
  const cell: RunCell = { around: [lake, road], ways: [
    way('lake', long(106, 21, 4)), way('road', long(106.1, 21, 4)), way('stub', long(106.2, 21, 0.1)),
  ] };
  const { ways, networks } = rateRunning([cell, cell]); // a way in two squares counts once
  const level = (id: string) => ways.find((w) => w.id === id)!.level;

  it('puts a long lakeside path first and names it after the lake', () => {
    expect(ways).toHaveLength(3);
    expect(level('lake')).toBe('great');
    expect(networks[0]).toMatchObject({ name: 'West Lake', water: true });
    expect(Math.round(networks[0].metres / 100)).toBe(40);
  });
  it('doesn’t recommend a path along a big road, or a short stub', () => {
    expect(level('road')).toBe('ok');
    expect(level('stub')).toBe('ok');
    expect(networks).toHaveLength(1);
  });
  it('includes a quiet lakeside street, but never as great', () => {
    const r = rateRunning([{ around: [lake], ways: [way('street', long(106, 21, 4), 'residential')] }]);
    expect(r.ways[0]).toMatchObject({ level: 'good', street: true });
  });
  it('lists a lake once, even when its paths are cut in two', () => {
    const half = { kind: 'water' as const, name: 'West Lake', lines: [long(106.0002, 21, 4)], polygons: [] };
    const a = way('a', long(106, 21, 1.5)), b = way('b', long(106, 21.0145, 1.5)); // about 110 m apart
    const r = rateRunning([{ around: [half], ways: [a, b] }]);
    expect(r.networks).toHaveLength(1);
    expect(r.networks[0].ways).toHaveLength(2);
    expect(r.ways[0].network.metres).toBeLessThan(1600); // the rating still knows there's a gap
  });
  it('adds up paths that join, wherever they meet', () => {
    const a = way('a', long(106, 21, 1.6)), b = way('b', [a.coords[5], [106.0001, 21.0001]]);
    const r = rateRunning([{ around: [lake], ways: [a, b] }]);
    expect(r.ways[0].network).toBe(r.ways[1].network);
  });
});

it('reads clipped shapes, skipping empty ones', () => {
  const g = (geometry: unknown) => ({ geometry, properties: { kind: 'green', name: null } }) as never;
  expect(toAround([g({ type: 'GeometryCollection', geometries: [] }), g(null), g({ type: 'Polygon', coordinates: [] }), g({ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] })])).toHaveLength(1);
});
