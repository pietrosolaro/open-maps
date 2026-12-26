// Turns files a user drops in (GPX, TCX, FIT, gzipped versions, or a whole Strava account
// archive ZIP) into Walks. Runs in the browser; tests pass in xmldom's DOMParser.
import { gpx, tcx } from '@tmcw/togeojson';
import { Decoder, Stream } from '@garmin/fitsdk';
import { gunzipSync, unzipSync, strFromU8 } from 'fflate';
import { type Coord, type Walk, type WalkSource, isFootSport, normaliseSport, trackLengthM } from './types.ts';

type DomParserCtor = new () => { parseFromString(s: string, type: string): unknown };

export interface ParseOptions {
  DOMParser?: DomParserCtor;
}

export interface ImportResult {
  walks: Walk[];
  /** Files we looked at but didn't import, with the reason. */
  skipped: { file: string; reason: string }[];
}

const SEMICIRCLE_TO_DEG = 180 / 2 ** 31;

export function parseWalkFile(fileName: string, bytes: Uint8Array, opts: ParseOptions = {}): ImportResult {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.zip')) return parseStravaArchive(bytes, opts);
  try {
    const walk = parseTrack(fileName, bytes, opts, { source: 'file', id: 'file:' + fnv1a(bytes) });
    return walk ? { walks: [walk], skipped: [] } : { walks: [], skipped: [{ file: fileName, reason: 'no GPS points' }] };
  } catch (e) {
    return { walks: [], skipped: [{ file: fileName, reason: (e as Error).message }] };
  }
}

interface TrackMeta {
  source: WalkSource;
  id: string;
  name?: string;
  sport?: string;
}

/** Parses one GPX/TCX/FIT file (optionally .gz). Returns null when it has no GPS points. */
export function parseTrack(fileName: string, bytes: Uint8Array, opts: ParseOptions, meta: TrackMeta): Walk | null {
  let name = fileName.toLowerCase();
  if (name.endsWith('.gz')) {
    bytes = gunzipSync(bytes);
    name = name.slice(0, -3);
  }
  let parsed: { coords: Coord[]; startTime: string | null; name?: string; sport?: string };
  if (name.endsWith('.fit')) parsed = parseFit(bytes);
  else if (name.endsWith('.gpx') || name.endsWith('.tcx')) parsed = parseXml(name, strFromU8(bytes), opts);
  else throw new Error('unsupported file type');

  if (parsed.coords.length < 2) return null;
  return {
    id: meta.id,
    source: meta.source,
    name: meta.name || parsed.name || fileName.replace(/\.(gpx|tcx|fit)(\.gz)?$/i, ''),
    sport: normaliseSport(meta.sport ?? parsed.sport),
    startTime: parsed.startTime,
    distanceM: Math.round(trackLengthM(parsed.coords)),
    coords: parsed.coords,
  };
}

function parseXml(name: string, text: string, opts: ParseOptions) {
  const Parser = opts.DOMParser ?? (globalThis as { DOMParser?: DomParserCtor }).DOMParser;
  if (!Parser) throw new Error('no DOMParser available');
  // Some exports (notably Garmin TCX) start with whitespace before the XML declaration.
  const doc = new Parser().parseFromString(text.trimStart(), 'text/xml') as Document;
  const fc = name.endsWith('.tcx') ? tcx(doc) : gpx(doc);
  const coords: Coord[] = [];
  let startTime: string | null = null;
  let trackName: string | undefined;
  let sport: string | undefined;
  for (const f of fc.features) {
    const g = f.geometry;
    if (!g) continue;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    for (const line of lines) for (const p of line) coords.push(p.length > 2 ? [p[0], p[1], p[2]] : [p[0], p[1]]);
    const props = (f.properties ?? {}) as Record<string, unknown>;
    trackName ??= typeof props.name === 'string' ? props.name : undefined;
    sport ??= typeof props.type === 'string' ? props.type : undefined;
    const times = (props.coordinateProperties as { times?: unknown } | undefined)?.times;
    const first = Array.isArray(times) ? (Array.isArray(times[0]) ? times[0][0] : times[0]) : undefined;
    startTime ??= typeof first === 'string' ? first : typeof props.time === 'string' ? props.time : null;
  }
  return { coords, startTime, name: trackName, sport };
}

function parseFit(bytes: Uint8Array) {
  const stream = Stream.fromByteArray(Array.from(bytes));
  if (!Decoder.isFIT(stream)) throw new Error('not a FIT file');
  const { messages, errors } = new Decoder(stream).read();
  if (errors.length && !messages.recordMesgs?.length) throw new Error('could not read FIT file');
  const coords: Coord[] = [];
  let startTime: string | null = null;
  for (const r of (messages.recordMesgs ?? []) as Record<string, unknown>[]) {
    const lat = r.positionLat, lon = r.positionLong;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const ele = typeof r.enhancedAltitude === 'number' ? r.enhancedAltitude : typeof r.altitude === 'number' ? r.altitude : undefined;
    const c: Coord = ele === undefined
      ? [lon * SEMICIRCLE_TO_DEG, lat * SEMICIRCLE_TO_DEG]
      : [lon * SEMICIRCLE_TO_DEG, lat * SEMICIRCLE_TO_DEG, ele];
    coords.push(c);
    if (!startTime && r.timestamp instanceof Date) startTime = r.timestamp.toISOString();
  }
  const session = (messages.sessionMesgs?.[0] ?? {}) as Record<string, unknown>;
  const sport = typeof session.sport === 'string' ? session.sport : undefined;
  return { coords, startTime, sport };
}

/**
 * Strava "Download your account" archive: activities.csv lists every activity with its type
 * and the path of its original file under activities/. We import only walks, hikes and runs and
 * never read the (often huge) media folder.
 */
export function parseStravaArchive(bytes: Uint8Array, opts: ParseOptions = {}): ImportResult {
  const files = unzipSync(bytes, { filter: (f) => f.name === 'activities.csv' || f.name.startsWith('activities/') });
  const csv = files['activities.csv'];
  if (!csv) return { walks: [], skipped: [{ file: 'archive', reason: 'no activities.csv: is this a Strava archive?' }] };

  const rows = parseCsv(strFromU8(csv));
  const header = rows.shift() ?? [];
  const col = (n: string) => header.indexOf(n);
  const iId = col('Activity ID'), iName = col('Activity Name'), iType = col('Activity Type'), iFile = col('Filename');
  if ([iId, iType, iFile].some((i) => i < 0)) {
    return { walks: [], skipped: [{ file: 'activities.csv', reason: 'unexpected columns' }] };
  }

  const result: ImportResult = { walks: [], skipped: [] };
  for (const row of rows) {
    const type = row[iType], file = row[iFile];
    if (!isFootSport(type)) continue;
    if (!file) { result.skipped.push({ file: row[iName] ?? row[iId], reason: 'no GPS file (manual activity?)' }); continue; }
    const data = files[file];
    if (!data) { result.skipped.push({ file, reason: 'missing from archive' }); continue; }
    try {
      const walk = parseTrack(file, data, opts, { source: 'strava_archive', id: 'strava:' + row[iId], name: row[iName], sport: type });
      if (walk) result.walks.push(walk); else result.skipped.push({ file, reason: 'no GPS points' });
    } catch (e) {
      result.skipped.push({ file, reason: (e as Error).message });
    }
  }
  return result;
}

/** RFC 4180 CSV: quoted fields may contain commas, quotes ("") and newlines. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function fnv1a(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0') + bytes.length.toString(16);
}
