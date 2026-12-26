import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import { gzipSync, strToU8 } from 'fflate';
import { parseCsv, parseWalkFile } from '../src/walks/parse.ts';
import { decodePolyline } from '../src/walks/types.ts';
import { POINTS, fit, gpx, stravaArchive } from './fixtures.ts';

const opts = { DOMParser: DOMParser as never };

describe('parseWalkFile', () => {
  it('reads a GPX track with name, type, start time and elevation', () => {
    const { walks, skipped } = parseWalkFile('walk.gpx', strToU8(gpx()), opts);
    expect(skipped).toEqual([]);
    expect(walks).toHaveLength(1);
    const w = walks[0];
    expect(w).toMatchObject({ source: 'file', name: 'Bulnes to Urriellu', sport: 'hike', startTime: '2026-07-01T08:00:00Z' });
    expect(w.coords[0]).toEqual(POINTS[0]);
    expect(w.distanceM).toBeGreaterThan(1500);
    expect(w.distanceM).toBeLessThan(2500);
    expect(w.id).toMatch(/^file:/);
  });

  it('reads a FIT activity, converting semicircles to degrees', () => {
    const { walks } = parseWalkFile('2026-07-02.fit', fit(), opts);
    expect(walks[0]).toMatchObject({ sport: 'hike', startTime: '2026-07-02T07:30:00.000Z', name: '2026-07-02' });
    const [lon, lat, ele] = walks[0].coords[0];
    expect(lon).toBeCloseTo(POINTS[0][0], 5);
    expect(lat).toBeCloseTo(POINTS[0][1], 5);
    expect(ele).toBeCloseTo(1100, 0);
  });

  it('reads gzipped files', () => {
    expect(parseWalkFile('a.gpx.gz', gzipSync(strToU8(gpx())), opts).walks).toHaveLength(1);
    expect(parseWalkFile('a.fit.gz', gzipSync(fit()), opts).walks).toHaveLength(1);
  });

  it('gives the same id to the same file imported twice', () => {
    const a = parseWalkFile('a.gpx', strToU8(gpx()), opts).walks[0];
    const b = parseWalkFile('renamed.gpx', strToU8(gpx()), opts).walks[0];
    expect(a.id).toBe(b.id);
  });

  it('reports unsupported and empty files instead of throwing', () => {
    expect(parseWalkFile('notes.txt', strToU8('hi'), opts).skipped[0].reason).toBe('unsupported file type');
    expect(parseWalkFile('empty.gpx', strToU8('<gpx xmlns="http://www.topografix.com/GPX/1/1"></gpx>'), opts).skipped[0].reason).toBe('no GPS points');
    expect(parseWalkFile('bad.fit', strToU8('nope'), opts).skipped[0].reason).toBe('not a FIT file');
  });
});

describe('Strava archive', () => {
  const { walks, skipped } = parseWalkFile('export_123.zip', stravaArchive(), opts);

  it('imports only walks, hikes and runs, named and typed from activities.csv', () => {
    expect(walks.map((w) => [w.id, w.name, w.sport, w.source])).toEqual([
      ['strava:101', 'Urriellu morning', 'hike', 'strava_archive'],
      ['strava:102', 'Fuente Dé loop', 'walk', 'strava_archive'],
      ['strava:103', 'Morning run', 'run', 'strava_archive'],
    ]);
    expect(walks[1].coords).toHaveLength(POINTS.length);
  });

  it('explains what it skipped', () => {
    expect(skipped).toEqual([
      { file: 'Treadmill walk', reason: 'no GPS file (manual activity?)' },
      { file: 'activities/105.gpx', reason: 'missing from archive' },
    ]);
  });
});

describe('helpers', () => {
  it('parses quoted CSV fields with commas, quotes and newlines', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi""\nthere"\r\n1,2')).toEqual([['a', 'b'], ['x, y', 'say "hi"\nthere'], ['1', '2']]);
  });

  it('decodes Google encoded polylines (Strava summary_polyline)', () => {
    // Example from Google's polyline documentation.
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]);
  });
});
