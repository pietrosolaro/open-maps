import { Decoder, Stream } from '@garmin/fitsdk';
import { DOMParser } from '@xmldom/xmldom';
import { gpx as readGpx } from '@tmcw/togeojson';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toFitCourse } from '../src/export/fit.ts';
import { toGpx } from '../src/export/gpx.ts';
import { type Route, type Stretch, climb, decodePolyline6, hikingMinutes, planRoutes, summarise, tripToRoute, withElevation } from '../src/route/plan.ts';
import type { Coord } from '../src/walks/types.ts';

function encode6(pts: number[][]): string {
  let out = '', lat = 0, lon = 0;
  const put = (d: number) => { let v = d < 0 ? ~(d << 1) : d << 1; while (v >= 32) { out += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } out += String.fromCharCode(v + 63); };
  for (const [x, y] of pts) { const a = Math.round(y * 1e6), o = Math.round(x * 1e6); put(a - lat); put(o - lon); lat = a; lon = o; }
  return out;
}
const LINE = [[7.96, 46.58], [7.97, 46.585], [7.98, 46.59]];
const stretch = (s: Partial<Stretch>): Stretch => ({ wayId: 1, from: 0, to: 1, metres: 1000, sac: '', trail: true, edits: 5, edited: '2026-01-01', ...s });
afterEach(() => vi.unstubAllGlobals());

describe('route maths', () => {
  it('decodes routing-server shapes', () => { expect(decodePolyline6(encode6(LINE))).toEqual(LINE); });
  it('ignores small height noise when adding up the climb', () => {
    const c = [100, 102, 99, 101, 150, 148, 151, 120].map((e): Coord => [0, 0, e]);
    expect(climb(c)).toEqual({ up: 50, down: 30 });
  });
  it('follows the DIN signpost rule: 12 km with 900 m up is 4 h 30', () => { expect(hikingMinutes(12000, 900, 0)).toBe(270); });
  it('leaves heights off when the server has gaps', () => { expect(withElevation([[0, 0], [0, 1]], [1, null], 30)[0]).toHaveLength(2); });
  it('gives each stage of a longer trip its own numbers', () => {
    const r = tripToRoute({ legs: [{ shape: encode6(LINE.slice(0, 2)) }, { shape: encode6(LINE.slice(1)) }] }, LINE as [number, number][]).route;
    expect(r.stages).toHaveLength(2);
    expect(Math.abs(r.stages[0].metres + r.stages[1].metres - r.metres)).toBeLessThan(3);
    expect(r.coords).toHaveLength(3);
  });
  it('reports a point the route could not reach', () => {
    const r = tripToRoute({ legs: [{ shape: encode6(LINE) }] }, [[7.96, 46.58], [7.98, 46.6]]).route;
    expect(r.missed).toHaveLength(1);
    expect(r.missed[0]).toMatchObject({ index: 1 });
  });
});

describe('planRoutes', () => {
  const server = (osmOk: boolean) => vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/route')) {
      expect(JSON.parse(init!.body as string).costing_options.pedestrian.max_hiking_difficulty).toBe(2);
      return new Response(JSON.stringify({ trip: { legs: [{ shape: encode6(LINE), elevation: [1000, 1100, 1200], elevation_interval: 1000 }] } }));
    }
    if (url.endsWith('/trace_attributes')) return new Response(JSON.stringify({ edges: [{ way_id: 7, sac_scale: 1, use: 'path', begin_shape_index: 0, end_shape_index: 1 }, { way_id: 8, use: 'path', begin_shape_index: 1, end_shape_index: 2 }] }));
    if (!osmOk) return new Response('', { status: 500 });
    return new Response(JSON.stringify({ elements: [{ id: 7, version: 6, timestamp: '2026-01-01T00:00:00Z', tags: { highway: 'path', sac_scale: 'alpine_hiking' } }, { id: 8, version: 1, timestamp: '2009-01-01T00:00:00Z', tags: { highway: 'path' } }] }));
  });
  it('uses OpenStreetMap’s current rating over the routing server’s older copy', async () => {
    vi.stubGlobal('fetch', server(true));
    const s = summarise((await planRoutes([[7.96, 46.58], [7.98, 46.59]], 2))[0], new Date('2026-07-01'))!;
    expect(s.hardest).toBe('4');
    expect(s.unratedMetres).toBeGreaterThan(500);
    expect(s.trusted).toBeCloseTo(0.5, 1);
  });
  it('says trust is unknown when OpenStreetMap is down', async () => {
    vi.stubGlobal('fetch', server(false));
    expect(summarise((await planRoutes([[7.96, 46.58], [7.98, 46.59]], 2))[0])!.trusted).toBeNull();
  });
  it('explains an impossible route', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error_code: 442 }), { status: 400 })));
    await expect(planRoutes([[0, 0], [1, 1]], 1)).rejects.toThrow(/higher limit/);
  });
});

it('summarise separates roads from unrated trails', () => {
  const r = { stretches: [stretch({ trail: false }), stretch({ metres: 300 }), stretch({ sac: '3', metres: 200 })] } as Route;
  expect(summarise(r)!.bySac).toEqual({ road: 1000, '': 300, '3': 200 });
});

describe('export', () => {
  const coords: Coord[] = [[7.96, 46.58, 1000], [7.97, 46.585, 1100.5], [-7.98, -46.59, 1200]];
  it('writes GPX other software can read', () => {
    const xml = toGpx('Up & <down>', coords);
    const f = readGpx(new DOMParser().parseFromString(xml, 'text/xml') as never).features[0];
    expect(f!.properties!.name).toBe('Up & <down>');
    expect((f!.geometry as GeoJSON.LineString).coordinates).toEqual(coords);
  });
  it('writes a valid FIT course with increasing distance and time', () => {
    const bytes = toFitCourse('Männlichen', coords, { up: 200, down: 0, minutes: 90 });
    const dec = new Decoder(Stream.fromByteArray([...bytes]));
    expect(dec.checkIntegrity()).toBe(true);
    const { messages, errors } = dec.read();
    expect(errors).toEqual([]);
    expect(messages.fileIdMesgs![0].type).toBe('course');
    expect(messages.courseMesgs![0].name).toBe('Männlichen');
    const rec = messages.recordMesgs!;
    expect(rec).toHaveLength(3);
    expect((rec[2].positionLat! * 180) / 2 ** 31).toBeCloseTo(-46.59, 5);
    expect(rec[2].distance!).toBeGreaterThan(rec[1].distance!);
    expect(+rec[2].timestamp! - +rec[0].timestamp!).toBe(90 * 60_000);
  });
});
