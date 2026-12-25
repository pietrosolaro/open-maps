import { describe, expect, it, vi } from 'vitest';
import { cellBbox, cellOf, cellsAlong, cellsFor } from '../src/osm/cells.ts';
import { toHistory } from '../src/osm/history.ts';
import { type CellData, buildSql, fetchCells, parseElements } from '../src/osm/fetch.ts';
import { TrailStore } from '../src/osm/store.ts';
import { type Trail, gradeOf, levelOf, sacLevel, trailNotes } from '../src/trails/trails.ts';

const way = (id: number, tags: Record<string, string>, geometry = [{ lat: 46, lon: 8 }, { lat: 46.001, lon: 8.001 }]) =>
  ({ type: 'way' as const, id, version: 3, timestamp: '2025-01-29T12:27:24Z', user: 'ann', tags, geometry });

describe('cells', () => {
  it('contain the points they are looked up by, in both hemispheres', () => {
    for (const [lon, lat] of [[7.75, 46.02], [-72.98, -50.95], [175.6, -39.1]]) {
      const [w, s, e, n] = cellBbox(cellOf(lon, lat));
      expect(lon >= w && lon <= e && lat >= s && lat <= n).toBe(true);
    }
  });
  it('wrap when the map is scrolled past the date line', () => {
    expect(cellsFor([187, 46, 187, 46])).toEqual(cellsFor([-173, 46, -173, 46]));
  });
  it('cover the gaps of a sparse track', () => {
    expect(cellsAlong([[8, 46], [8.5, 46]]).length).toBeGreaterThanOrEqual(6);
  });
});

describe('reading OpenStreetMap', () => {
  it('maps difficulty tags, taking the hardest of several and leaving unknown ones unrated', () => {
    expect(['hiking', 'difficult_alpine_hiking', 'hiking;alpine_hiking', 'strolling', 'yes', undefined].map(sacLevel)).toEqual(['1', '6', '4', '1', '', '']);
  });
  it('parses trails and huts', () => {
    const d = parseElements([
      way(5, { highway: 'path', sac_scale: 'mountain_hiking' }),
      { type: 'relation', id: 9, center: { lat: 46, lon: 8 }, tags: { tourism: 'alpine_hut', name: 'Hut', ele: '2500' } },
      way(6, { tourism: 'alpine_hut' }),
    ]);
    expect(d.trails).toMatchObject([{ id: 'w5', sac: '2', version: 3, edited: '2025-01-29' }]);
    expect(d.places).toMatchObject([{ id: 'r9', kind: 'hut', ele: 2500 }]);
  });
  it('reads Geofabrik’s answer, including an empty one', async () => {
    const cell = cellOf(8, 46);
    const answer = (features: unknown) => vi.fn(async () => new Response(JSON.stringify({ features }))) as never;
    const got = await fetchCells([cell], answer([{ geometry: { type: 'MultiLineString', coordinates: [[[8, 46], [8.001, 46.001]]] }, properties: { osm_type: 'W', osm_id: 5, tags: { highway: 'path', sac_scale: 'hiking' } } }]));
    expect(got.get(cell)!.trails).toMatchObject([{ id: 'w5', sac: '1', version: null, coords: [[8, 46], [8.001, 46.001]] }]);
    expect((await fetchCells([cell], answer(null))).get(cell)!.trails).toEqual([]);
  });
  it('falls back to Overpass, and rejects partial answers sent as success', async () => {
    const cell = cellOf(8, 46);
    const doFetch = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ elements: [], remark: 'runtime error: Query timed out' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ elements: [way(5, { highway: 'path' })] })));
    const got = await fetchCells([cell], doFetch as never, 0);
    expect(new Set(doFetch.mock.calls.map((c) => c[0])).size).toBe(3);
    expect(got.get(cell)!.trails).toHaveLength(1);
    await expect(fetchCells([cell], vi.fn(async () => new Response('', { status: 504 })) as never, 0)).rejects.toThrow('504');
  });
  it('asks only for the cells it was given', () => {
    expect(buildSql(['1/1', '2/2']).match(/ST_MakeEnvelope/g)).toHaveLength(4); // trails and places
  });
});

describe('TrailStore', () => {
  const data = (id: string): CellData => ({ trails: [{ id } as Trail], places: [] });
  it('fetches each area once, and recovers after a failure', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('busy')).mockImplementation(async (ks: string[]) => new Map(ks.map((k) => [k, data(k)])));
    const store = new TrailStore({ read: async (k) => (k === 'cached' ? data('c') : null), write: async () => {}, fetch, edits: async () => new Map() });
    await expect(store.load(['a'])).rejects.toThrow('busy');
    await store.load(['a', 'cached']);
    await store.load(['a', 'cached']);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([['a'], ['a']]);
    expect(store.trails().map((t) => t.id).sort()).toEqual(['a', 'c']);
  });
  it('looks up edit dates once, and leaves unknown ones unknown', async () => {
    const cell: CellData = { trails: [{ id: 'w1', osmId: 1, version: null }, { id: 'w2', osmId: 2, version: null }] as Trail[], places: [] };
    const edits = vi.fn(async () => new Map([[1, { version: 3, edited: '2025-01-01', editor: 'ann' }]]));
    const store = new TrailStore({ read: async () => null, write: async () => {}, fetch: async () => new Map([['a', cell]]), edits });
    await store.load(['a']);
    await store.loadEdits(['a']);
    expect(store.trails().map((t) => t.version)).toEqual([3, null]);
    await store.loadEdits(['a']);
    expect(edits.mock.calls.map((c) => (c as unknown[])[0])).toEqual([[1, 2], [2]]);
  });
  it('skips a view the user has left', async () => {
    const fetch = vi.fn();
    await new TrailStore({ read: async () => null, write: async () => {}, fetch, edits: async () => new Map() }).load(['a'], { wanted: () => false });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('trust notes', () => {
  const trail: Trail = { id: 'w1', osmId: 1, name: '', sac: '', track: false, surface: '', visibility: '', access: '', version: 1, edited: '2010-01-01', editor: '', coords: [] };
  const now = new Date('2026-07-01');
  it('never lets an unrated, stale, one-person trail look fine', () => {
    const notes = trailNotes(trail, null, now);
    expect(notes.every((n) => !n.good)).toBe(true);
    expect(notes.map((n) => n.text).join()).toMatch(/rated.*5 years.*one person/s);
  });
  it('reads rating changes from the history', () => {
    const v = (version: number, user: string, sac?: string) => ({ version, user, timestamp: '2020-01-01T00:00:00Z', tags: (sac ? { sac_scale: sac } : {}) as Record<string, string> });
    const h = toHistory([v(1, 'a'), v(2, 'b', 'hiking'), v(3, 'b', 'alpine_hiking'), v(4, 'c')]);
    expect(h.entries.map((e) => e.change)).toEqual(['other', 'rated', 'rerated', 'unrated']);
    expect(h).toMatchObject({ people: 3, rerated: 1 });
  });
});

describe('tracks', () => {
  const way = (tags: Record<string, string>) => parseElements([{ type: 'way', id: 1, tags, geometry: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }] }]).trails[0];
  it('marks unrated tracks, and doesn’t warn that they lack a rating', () => {
    const t = way({ highway: 'track' });
    expect([levelOf(t), gradeOf(t)]).toEqual(['track', 'Forest or farm track']);
    expect(trailNotes(t, null)).toEqual([]);
  });
  it('treats a rated track as a trail', () => {
    expect(levelOf(way({ highway: 'track', sac_scale: 'mountain_hiking' }))).toBe('2');
    expect(levelOf(way({ highway: 'path' }))).toBe('0');
  });
});

it('covers a box with bigger cells when zoomed out', () => {
  const [k, ...rest] = cellsFor([13.8, 37.85, 13.9, 37.9], 9);
  expect(rest).toEqual([]);
  const [w, s, e, n] = cellBbox(k, 9);
  expect(w <= 13.8 && e >= 13.9 && s <= 37.85 && n >= 37.9).toBe(true);
});
