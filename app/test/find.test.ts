import { describe, expect, it } from 'vitest';
import type { Area, Dest, Pt, Way } from '../src/find/area.ts';
import { joinRoads, toLandUse, toWay } from '../src/find/area.ts';
import { type Facts, daylight, gaps, judge, readTracks, roughTemperature, spots } from '../src/find/evidence.ts';
import { type Hike, findHikes, network, share, trailMetres } from '../src/find/hikes.ts';
import { decodeShare, encodeShare, matchLegs, simplify } from '../src/find/link.ts';
import { tilesAlong } from '../src/find/offline.ts';
import { type Answer, problems, readReport, reportText, subjectOf } from '../src/find/reports.ts';
import { type Saved, toAnswer } from '../src/find/saved.ts';
import type { Terrain } from '../src/find/terrain.ts';

const NOW = new Date('2026-12-26T12:00:00Z');
const D = 0.001; // about 111 m
const way = (id: number, coords: Pt[], x: Partial<Way> = {}): Way => ({ id, name: '', coords, trail: true, track: false, busy: false, steps: false, sac: '1', visibility: '', closed: false, notes: [], ...x });
const run = (from: Pt, dx: number, dy: number, n: number): Pt[] => Array.from({ length: n + 1 }, (_, i) => [+(from[0] + dx * i).toFixed(7), +(from[1] + dy * i).toFixed(7)]);
const peak: Dest = { id: 'n1', kind: 'peak', name: 'Test Peak', local: '', at: [0.03, 0], reach: 80, famous: true, languages: 3 };
const flat: Terrain = { at: (lon) => 100 + Math.max(0, lon) * 8000 }; // climbs 240 m to the peak
const area = (ways: Way[], x: Partial<Area> = {}): Area => ({ box: [-1, -1, 1, 1], ways, dests: [peak], access: [{ at: [0, 0], kind: 'parking', name: 'Lot' }], signed: [], parks: [], ...x });
const out = way(1, run([0, 0], D, 0, 30)), other = [way(2, run([0, 0], 0, D, 6)), way(3, run([0, 0.006], D, 0, 30)), way(4, run([0.03, 0.006], 0, -D, 6))];
const road = way(9, run([0, 0], -D, 0, 5), { trail: false, sac: '' });
const search = (a: Area, minutes = 180, effort: 'easy' | 'medium' | 'hard' = 'medium') => findHikes(a, network(a, flat), flat, { minutes, effort }, [0, 0]);

describe('finding hikes', () => {
  it('makes a round trip that starts and ends in the same place', async () => {
    const [x] = await search(area([out, road]));
    expect(x.name).toBe('Test Peak');
    expect(x.loop).toBe(false);
    expect(x.coords[0].slice(0, 2)).toEqual([0, 0]);
    expect(x.coords.at(-1)!.slice(0, 2)).toEqual([0, 0]);
    expect(x.metres).toBeGreaterThan(6500);
    expect(x.up).toBeGreaterThan(200);
    expect(x.startName).toBe('Lot');
    expect(x.coords[x.turn].slice(0, 2)).toEqual([0.03, 0]);
  });
  it('comes back another way when there is one', async () => {
    const [x] = await search(area([out, ...other, road]));
    expect(x.loop).toBe(true);
  });
  it('never uses closed paths or ones above the limit', async () => {
    expect(await search(area([{ ...out, closed: true }, road]))).toEqual([]);
    expect(await search(area([{ ...out, sac: '3' }, road]))).toEqual([]);
    expect(await search(area([{ ...out, sac: '3' }, road]), 180, 'hard')).toHaveLength(1);
  });
  it('judges unrated paths by how steep they are, except stairs', async () => {
    const steep: Terrain = { at: (lon) => Math.max(0, lon) * 40_000 }; // about 36%
    const a = area([{ ...out, sac: '' }, road]), go = (x: Area) => findHikes(x, network(x, steep), steep, { minutes: 420, effort: 'medium' }, [0, 0]);
    expect(await go(a)).toEqual([]);
    const short = area([way(1, run([0, 0], D, 0, 12), { sac: '', steps: true }), road], { dests: [{ ...peak, at: [0.012, 0] }] });
    expect(await go({ ...short })).toHaveLength(1);
  });
  it('leaves out strolls and flat walks to minor sights', async () => {
    const short = area([way(1, run([0, 0], D, 0, 8)), road], { dests: [{ ...peak, at: [0.008, 0] }] });
    expect(await search(short)).toEqual([]);
    const level: Terrain = { at: () => 5 }, a = area([out, road], { dests: [{ ...peak, kind: 'sight', famous: false }] });
    expect(await findHikes(a, network(a, level), level, { minutes: 180, effort: 'medium' }, [0, 0])).toEqual([]);
  });
  it('starts from the joined-up path when the goal sits on a loose scrap', async () => {
    const scrap = way(9, [[0.0301, 0.0003], [0.0303, 0.0003]]), at: [number, number] = [0.0301, 0.0003];
    const a = area([out, road, scrap], { dests: [{ ...peak, at }] });
    expect((await search(a)).map((x) => x.name)).toEqual((await search(area([out, road], { dests: [{ ...peak, at }] }))).map((x) => x.name));
  });
  it('lists a place mapped twice only once', async () => {
    const a = area([out, road], { dests: [peak, { ...peak, id: 'again', at: [peak.at[0] - 0.012, 0] }] });
    expect(await search(a)).toHaveLength(1);
  });
  it('keeps only roads that meet a path', () => {
    const far = way(10, run([0.5, 0.5], D, 0, 3), { trail: false });
    expect(joinRoads([out], [road, far]).map((w) => w.id)).toEqual([1, 9]);
  });
  it('reads closures, ladders and fords from map tags', () => {
    const row = (t: object) => toWay({ geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties: { osm_id: 5, t: { highway: 'path', ...t } } })!;
    expect(row({ access: 'private' }).closed).toBe(true);
    expect(row({ access: 'private', foot: 'yes' }).closed).toBe(false);
    expect(row({ ladder: 'yes', ford: 'no' }).notes).toEqual(['ladder']);
  });
  it('ignores unsafe park links', () => {
    const { parks } = toLandUse([{ geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }, properties: { kind: 'park', name: 'P', website: 'javascript:alert(1)' } }]);
    expect(parks[0].website).toBe('');
  });
});

const hike = async (): Promise<Hike> => (await search(area([out, road])))[0];
const edits = (edited: string, version = 3) => new Map([[1, { version, edited, editor: 'a' }]]);
const good: Facts = { tracks: { least: 3, atDest: 9, latest: 2026 }, edits: edits('2026-05-01') };

describe('evidence', () => {
  it('needs several independent signs for "well proven"', async () => {
    const h = await hike();
    expect(judge(h, good, 0, NOW).level).toBe('proven');
    expect(judge(h, { ...good, tracks: { least: 0, atDest: 0, latest: null } }, 0, NOW).level).toBe('some');
    expect(judge({ ...h, legs: h.legs.map((l) => ({ ...l, sac: '' })) }, { tracks: { least: 0, atDest: 0, latest: null }, edits: edits('2012-01-01', 1) }, 0, NOW).level).toBe('unknown');
  });
  it('drops to "some" after one reported problem', async () => expect(judge(await hike(), good, 1, NOW).level).toBe('some'));
  it('is unknown when part of it is closed or off the map', async () => {
    const h = await hike();
    expect(judge({ ...h, legs: h.legs.map((l) => ({ ...l, notes: ['closed'] })) }, good, 0, NOW).level).toBe('unknown');
    expect(judge({ ...h, legs: h.legs.map((l) => ({ ...l, wayId: 0 })) }, good, 0, NOW).level).toBe('unknown');
  });
  it('says when it could not check, instead of assuming', async () => {
    const v = judge(await hike(), { tracks: null, edits: null }, 0, NOW);
    expect(v.level).not.toBe('proven');
    expect(v.missing.filter((m) => /didn’t answer/.test(m))).toHaveLength(2);
  });
  it('sums the gaps up in a sentence', () => expect(gaps({ level: 'unknown', known: [], risks: [], points: 0, missing: ['Who walks this way: x.', 'How hard it is: y.', 'What it’s like right now: z.'] })).toBe('We don’t know who walks this way or how hard it is.'));
  it('counts people, not recordings', () => {
    const trk = (u: string) => `<trk>${u ? `<url>/user/${u}/traces/1</url>` : ''}<time>2024-01-01</time></trk>`;
    expect(readTracks(trk('ann') + trk('ann') + trk('bob') + trk('') + trk(''), 2026)).toEqual({ count: 3, latest: 2024 });
    expect(readTracks('<trk><time>1970-01-01</time></trk>', 2026).latest).toBeNull();
  });
  it('looks for walkers on the way out, ending at the goal', async () => expect(spots(await hike()).at(-1)).toEqual([0.03, 0]));
  it('knows seasons and daylight on both halves of the world', () => {
    const jul = new Date('2026-07-15T12:00:00Z');
    expect(roughTemperature(46, 3000, NOW)).toBeLessThan(0);
    expect(roughTemperature(46, 1500, jul)).toBeGreaterThan(5);
    expect(roughTemperature(-34, 500, NOW)).toBeGreaterThan(roughTemperature(-34, 500, jul));
    expect(roughTemperature(20, 300, NOW)).toBeGreaterThan(10);
    expect(daylight(54, NOW)).toBeLessThan(8.5);
    expect(daylight(-54, NOW)).toBeGreaterThan(15);
    expect(daylight(80, NOW)).toBe(0);
  });
});

describe('sharing', () => {
  const plan = { when: '2027-01-02T08:00', note: 'Meet at the bus stop, Tả Van 🥾' };
  it('survives the trip through a link', async () => {
    const h = await hike(), s = decodeShare(encodeShare({ hike: h, plan }))!;
    expect(s.plan).toEqual(plan);
    expect(s.hike.name).toBe('Test Peak');
    expect(Math.abs(s.hike.metres - h.metres)).toBeLessThan(30);
    expect(encodeShare({ hike: h, plan })).toMatch(/^[\w-]+$/);
  });
  it('carries no verdict, so a link can’t claim a hike is proven', async () => expect(decodeShare(encodeShare({ hike: await hike(), plan }))!.hike.legs).toEqual([]));
  it('refuses damaged or made-up links', () => {
    for (const bad of ['', 'x', btoa('{}'), btoa('[1]'), btoa(JSON.stringify([1, 'k', 'n', 'peak', [500, 0], '', '', '??', '', '', '']))]) expect(decodeShare(bad)).toBeNull();
  });
  it('matches a line to the open path when a closed one runs beside it', () => {
    const beside = way(7, run([0, 0.00005], D, 0, 30), { closed: true });
    const legs = matchLegs(run([0, 0], D, 0, 30), [beside, out], () => false);
    expect(legs.map((l) => l.wayId)).toEqual([1]);
    expect(matchLegs(run([0, 0.01], D, 0, 3), [out], () => false)[0].wayId).toBe(0);
  });
  it('drops only points that don’t matter', () => expect(simplify([[0, 0], [0.001, 0], [0.002, 0], [0.002, 0.002]], 4)).toEqual([[0, 0], [0.002, 0], [0.002, 0.002]]));
});

describe('after the hike', () => {
  const a: Answer = { outcome: 'turned', what: ['High water'], note: 'Ford too deep', date: '2026-12-20', published: false };
  it('publishes something people and apps can both read', () => {
    expect(readReport({ opinion: reportText(a), mine: true })).toEqual({ outcome: 'turned', date: '2026-12-20', text: 'High water. Ford too deep', mine: true });
    expect(readReport({ opinion: 'Lovely cafe', mine: false })).toBeNull();
  });
  it('warns for a year, and never counts good news as a problem', () => {
    const r = (outcome: 'yes' | 'turned', date: string) => ({ outcome, date, text: '', mine: false });
    expect(problems([r('yes', '2026-12-01'), r('turned', '2026-12-01'), r('turned', '2025-01-01')], NOW)).toHaveLength(1);
  });
  it('tells places apart even when they have no map id', async () => {
    const h = await hike();
    expect(subjectOf(h).osm).toBe('node/1');
    expect(subjectOf({ ...h, key: 'v1,2' }).osm).not.toBe(subjectOf({ ...h, key: 'v3,4', dest: [3, 4] }).osm);
  });
  it('asks only once a planned hike should be over', async () => {
    const s = { hike: await hike(), plan: { when: '2026-12-25T08:00', note: '' }, answer: null } as Saved;
    expect(toAnswer([s, { ...s, plan: { when: '2026-12-28T08:00', note: '' } }, { ...s, answer: a }, { ...s, plan: { when: '', note: '' } }], NOW)).toEqual([s]);
  });
});

it('saves a modest number of map tiles for a hike', async () => {
  const t = tilesAlong((await hike()).coords, 14);
  expect(t).toContain('0/0/0');
  expect(t.length).toBeLessThan(80);
  expect(share((await hike()).legs, (l) => l.signed)).toBe(0);
  expect(trailMetres((await hike()).legs)).toBeGreaterThan(6000);
});
