import { describe, expect, it } from 'vitest';
import { type ContributionRow, computeHeatmap, validContribution } from '../server/heatmap.ts';
import { isoWeek, matchTrails, shareablePart, toContribution, trimEnds } from '../src/heatmap/contribution.ts';
import type { Coord, Walk } from '../src/walks/types.ts';
import { trackLengthM } from '../src/walks/types.ts';

// A straight north-south line of points every ~11 m (0.0001° lat) starting at lat0.
const line = (lon: number, lat0: number, n: number): [number, number][] => Array.from({ length: n }, (_, i) => [lon, lat0 + i * 0.0001]);

describe('matchTrails', () => {
  const trail = { id: 'A', coords: line(-4.8, 43.2, 50) }; // ~550 m
  const far = { id: 'B', coords: line(-4.79, 43.2, 50) }; // ~800 m east

  it('matches a trail walked along its length, even from a sparse track', () => {
    const sparse: Coord[] = [[-4.80005, 43.199], [-4.80005, 43.2055]]; // one long segment, ~4 m off
    expect(matchTrails(sparse, [trail, far])).toEqual(['A']);
  });

  it('ignores a trail only touched at one end', () => {
    const partial: Coord[] = line(-4.8, 43.2, 10); // first ~100 m of 550
    expect(matchTrails(partial, [trail])).toEqual([]);
  });

  it('ignores parallel paths further than the tolerance', () => {
    expect(matchTrails(line(-4.8006, 43.2, 50), [trail])).toEqual([]); // ~49 m west
  });
});

describe('trimEnds', () => {
  it('cuts 300-800 m from each end', () => {
    const track = line(-4.8, 43.2, 300); // ~3.3 km
    const trimmed = trimEnds(track, () => 0); // minimum 300 m each end
    const full = trackLengthM(track);
    expect(full - trackLengthM(trimmed)).toBeGreaterThan(590);
    expect(full - trackLengthM(trimmed)).toBeLessThan(640);
    expect(trimEnds(track, () => 0.999).length).toBeLessThan(trimmed.length);
  });

  it('drops walks too short to trim', () => {
    expect(trimEnds(line(-4.8, 43.2, 50))).toEqual([]);
  });
});

describe('toContribution', () => {
  it('shares trails, week and coarse start only', () => {
    const coords = line(-4.8, 43.19, 300);
    const walk: Walk = { id: 'strava:9', source: 'strava_archive', name: 'x', sport: 'hike', startTime: '2026-07-01T08:10:00Z', distanceM: 3300, coords };
    const c = toContribution(walk, shareablePart(walk, () => 0)!, [{ id: 'A', coords: line(-4.8, 43.2, 50) }])!;
    expect(c).toEqual({ kind: 'walk', source: 'strava_archive', walkKey: 'strava:9', week: '2026-W27', trailIds: ['A'], startCell: [-480, 4319], startSlot: Math.floor(Date.parse('2026-07-01T08:10:00Z') / 1_800_000) });
    expect(JSON.stringify(c)).not.toMatch(/43\.19\d/);
    expect(toContribution({ ...walk, sport: 'trailrun' }, coords, [{ id: 'A', coords: line(-4.8, 43.2, 50) }])!.kind).toBe('run');
  });

  it('never shares what came through Strava’s API, or a bike ride', () => {
    const walk: Walk = { id: 'strava:9', source: 'file', name: 'x', sport: 'unknown', startTime: '2026-07-01T08:10:00Z', distanceM: 3300, coords: line(-4.8, 43.19, 300) };
    expect(shareablePart(walk)).not.toBeNull();
    expect(shareablePart({ ...walk, source: 'strava_api' })).toBeNull();
    expect(shareablePart({ ...walk, sport: 'cycling' })).toBeNull();
  });
});

it('isoWeek follows ISO 8601', () => {
  expect(isoWeek(new Date('2026-01-01T00:00:00Z'))).toBe('2026-W01');
  expect(isoWeek(new Date('2027-01-01T00:00:00Z'))).toBe('2026-W53');
  expect(isoWeek(new Date('2026-12-28T00:00:00Z'))).toBe('2026-W53');
});

describe('computeHeatmap', () => {
  let n = 0;
  const row = (person: string, over: Partial<ContributionRow> = {}): ContributionRow => ({
    person, accountDay: 0, kind: 'walk', source: 'file', walkKey: 'w' + n++, week: '2026-W30', trailIds: ['T'], startCell: [0, 0], startSlot: 1000 + n * 10, ...over,
  });
  const opts = { minPeople: 3, currentWeek: '2026-W51' };

  it('counts each person once per trail and hides trails below the minimum', () => {
    const rows = [row('a'), row('a'), row('b'), row('c', { trailIds: ['T', 'U'] })];
    expect(computeHeatmap(rows, opts).trails).toEqual({ T: 3 });
  });

  it('counts a group that walked together as one person', () => {
    // a, b, c start at the same place within 30 minutes on the same trails; d walks alone.
    const together = { startCell: [5, 5] as [number, number], startSlot: 500 };
    const rows = [row('a', together), row('b', { ...together, startSlot: 501 }), row('c', together), row('d')];
    expect(computeHeatmap(rows, { ...opts, minPeople: 1 }).trails).toEqual({ T: 2 });
  });

  it('does not merge people who started at different places or times', () => {
    const rows = [row('a', { startSlot: 500 }), row('b', { startSlot: 503 }), row('c', { startSlot: 500, startCell: [9, 9] })];
    expect(computeHeatmap(rows, opts).trails).toEqual({ T: 3 });
  });

  it('links accounts that walk together twice and counts them once everywhere', () => {
    // a and b walk together twice on trail X; on trail T each walks alone, so without linking T would have 3 people.
    const rows = [
      row('a', { trailIds: ['X'], startSlot: 100 }), row('b', { trailIds: ['X'], startSlot: 100 }),
      row('a', { trailIds: ['X'], startSlot: 200 }), row('b', { trailIds: ['X'], startSlot: 200 }),
      row('a', { startSlot: 300 }), row('b', { startSlot: 400 }), row('c', { startSlot: 500 }),
    ];
    expect(computeHeatmap(rows, { ...opts, minPeople: 1 }).trails.T).toBe(2);
  });

  it('a ring of fake accounts walking together cannot push a trail over the minimum', () => {
    const fake = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map((p) => row(p, { trailIds: ['DANGER'], startSlot: 700, startCell: [1, 1] }));
    expect(computeHeatmap(fake, opts).trails).toEqual({});
  });

  it('counts walkers and runners separately', () => {
    const rows = [...['a', 'b', 'c'].map((p) => row(p)), ...['a', 'b', 'c', 'd'].map((p) => row(p, { kind: 'run' }))];
    expect(computeHeatmap(rows, opts)).toMatchObject({ trails: { T: 3 }, runs: { T: 4 } });
  });

  it('ignores accounts that are too new', () => {
    const rows = [row('a'), row('b'), row('c', { accountDay: 101 })];
    expect(computeHeatmap(rows, { ...opts, newestAccountDay: 100 }).trails).toEqual({});
    expect(computeHeatmap(rows, { ...opts, newestAccountDay: 101 }).trails).toEqual({ T: 3 });
  });

  it('holds back the current week', () => {
    const rows = ['a', 'b', 'c'].map((p) => row(p, { week: '2026-W51' }));
    expect(computeHeatmap(rows, opts)).toEqual({ minPeople: 3, throughWeek: null, trails: {}, runs: {} });
  });
});

describe('validContribution', () => {
  const ok = { kind: 'walk', source: 'file', walkKey: 'k', week: '2026-W30', trailIds: ['a', 'a', 'b'], startCell: [1, 2], startSlot: 5 };
  it('accepts a well-formed contribution and dedupes trail ids', () => {
    expect(validContribution(ok)).toEqual({ ...ok, trailIds: ['a', 'b'] });
  });
  it.each([
    ['data from Strava’s API', { source: 'strava_api' }], ['unknown kind', { kind: 'ride' }], ['bad week', { week: '2026-30' }], ['no trails', { trailIds: [] }], ['bad trail id', { trailIds: ['<script>'] }],
    ['float cell', { startCell: [1.5, 2] }], ['missing slot', { startSlot: undefined }],
  ])('rejects %s', (_, over) => {
    expect(validContribution({ ...ok, ...over })).toBeNull();
  });
});
