// Reads trails, peaks and huts from OpenStreetMap. Main source: Postpass, Geofabrik's public
// worldwide database, which answers in about a second. Backup: the often-overloaded Overpass servers.
import { type Bbox, type CellKey, cellBbox, intersects } from './cells.ts';
import { type Place, type Trail, sacLevel } from '../trails/trails.ts';

const POSTPASS = 'https://postpass.geofabrik.de/api/interpreter';
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];

export interface CellData { trails: Trail[]; places: Place[] }

/** Paths, the tracks that link them, and anything with a hiking difficulty, in SQL. Cells are numbers we computed, not user text. */
export function buildSql(cells: CellKey[]): string {
  const box = cells.map((c) => `geom && ST_MakeEnvelope(${cellBbox(c).map((v) => v.toFixed(5)).join(',')},4326)`).join(' OR ');
  return `SELECT osm_type, osm_id, tags, geom FROM postpass_line WHERE osm_type='W' AND (${box})
    AND (tags->>'highway' IN ('path','bridleway','track') OR (tags ? 'highway' AND tags ? 'sac_scale') OR (tags->>'highway'='footway' AND tags ? 'trail_visibility'))
    UNION ALL SELECT osm_type, osm_id, tags, ST_Centroid(geom) AS geom FROM postpass_pointpolygon WHERE (${box})
    AND ((tags->>'natural'='peak' AND tags ? 'name') OR tags->>'tourism' IN ('alpine_hut','wilderness_hut'))`;
}

/** Runs a read-only query on Geofabrik's public database. */
export async function postpass(sql: string, doFetch: typeof fetch = fetch): Promise<{ geometry: GeoJSON.Geometry | null; properties: Record<string, unknown> }[]> {
  const res = await doFetch(POSTPASS, { method: 'POST', body: new URLSearchParams({ data: sql }), signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { features: never[] | null }).features ?? [];
}

interface PostpassFeature {
  geometry: { type: 'MultiLineString'; coordinates: [number, number][][] } | { type: 'LineString'; coordinates: [number, number][] } | { type: 'Point'; coordinates: [number, number] };
  properties: { osm_type: 'N' | 'W' | 'R'; osm_id: number; tags: Record<string, string> };
}

export function fromPostpass(features: PostpassFeature[]): OsmElement[] {
  const types = { N: 'node', W: 'way', R: 'relation' } as const;
  return features.map(({ geometry: g, properties: p }): OsmElement => {
    const base = { type: types[p.osm_type], id: p.osm_id, tags: p.tags };
    if (g.type === 'Point') return { ...base, center: { lon: g.coordinates[0], lat: g.coordinates[1] } };
    const pts = g.type === 'LineString' ? g.coordinates : g.coordinates.flat();
    return { ...base, geometry: pts.map(([lon, lat]) => ({ lon, lat })) };
  });
}

/** The same for Overpass: paths plus anything with a hiking difficulty. City pavements (plain footways) are left out. */
export function buildQuery(cells: CellKey[]): string {
  const each = (f: (box: string) => string) => cells.map((c) => {
    const [w, s, e, n] = cellBbox(c);
    return f(`(${[s, w, n, e].map((v) => v.toFixed(5)).join(',')})`);
  }).join('');
  return `[out:json][timeout:40];(${each((b) =>
    `way["highway"]["sac_scale"]${b};way["highway"~"^(path|bridleway|track)$"]${b};way["highway"="footway"]["trail_visibility"]${b};`)});out meta geom;(${each((b) =>
    `node["natural"="peak"]["name"]${b};nwr["tourism"~"^(alpine_hut|wilderness_hut)$"]${b};`)});out center;`;
}

interface OsmElement {
  type: 'node' | 'way' | 'relation'; id: number; lat?: number; lon?: number; center?: { lat: number; lon: number };
  timestamp?: string; version?: number; user?: string; tags?: Record<string, string>; geometry?: ({ lat: number; lon: number } | null)[];
}

export function parseElements(elements: OsmElement[]): CellData {
  const trails = new Map<string, Trail>();
  const places = new Map<string, Place>();
  for (const el of elements) {
    const t = el.tags ?? {};
    if (el.type === 'way' && el.geometry && t.highway) {
      const coords = el.geometry.filter((g) => g !== null).map((g): [number, number] => [g.lon, g.lat]);
      if (coords.length < 2) continue;
      trails.set('w' + el.id, {
        id: 'w' + el.id, osmId: el.id, name: t.name ?? t.ref ?? '', sac: sacLevel(t.sac_scale), track: t.highway === 'track' && !sacLevel(t.sac_scale), surface: t.surface ?? '',
        visibility: t.trail_visibility ?? '', access: t.access ?? t.foot ?? '', version: el.version ?? null,
        edited: (el.timestamp ?? '').slice(0, 10), editor: el.user ?? '', coords,
      });
    } else {
      const at = el.center ?? (el.lat !== undefined && el.lon !== undefined ? { lat: el.lat, lon: el.lon } : null);
      const kind = t.natural === 'peak' ? 'peak' : t.tourism === 'alpine_hut' ? 'hut' : t.tourism === 'wilderness_hut' ? 'shelter' : null;
      if (!at || !kind) continue;
      const ele = Math.round(parseFloat(t.ele ?? ''));
      places.set(el.type[0] + el.id, {
        id: el.type[0] + el.id, kind, lon: at.lon, lat: at.lat, name: t.name ?? (kind === 'hut' ? 'Mountain hut' : 'Shelter'),
        ele: Number.isFinite(ele) ? ele : null, phone: t.phone ?? t['contact:phone'] ?? '', website: t.website ?? t['contact:website'] ?? '',
      });
    }
  }
  return { trails: [...trails.values()], places: [...places.values()] };
}

export function bboxOf(coords: [number, number][]): Bbox {
  const b: Bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of coords) {
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
}

/** Splits one answer back into its cells. A trail crossing a border belongs to both. */
export function splitByCell(data: CellData, cells: CellKey[]): Map<CellKey, CellData> {
  const boxes = cells.map((c) => [c, cellBbox(c)] as const);
  const out = new Map<CellKey, CellData>(cells.map((c) => [c, { trails: [], places: [] }]));
  for (const t of data.trails) {
    const b = bboxOf(t.coords);
    for (const [c, box] of boxes) if (intersects(b, box)) out.get(c)!.trails.push(t);
  }
  for (const p of data.places)
    for (const [c, box] of boxes) if (intersects([p.lon, p.lat, p.lon, p.lat], box)) out.get(c)!.places.push(p);
  return out;
}

// Servers that couldn't be reached at all (blocked, offline) are left alone for the session.
const unreachable = new Set<string>();

/** The free servers turn requests away for a few seconds at a time, so keep trying politely. */
export async function fetchCells(cells: CellKey[], doFetch: typeof fetch = fetch, pauseMs = 3000): Promise<Map<CellKey, CellData>> {
  const body = new URLSearchParams({ data: buildQuery(cells) });
  let lastError = 'no answer';
  try {
    return splitByCell(parseElements(fromPostpass((await postpass(buildSql(cells), doFetch)) as unknown as PostpassFeature[])), cells);
  } catch (e) { lastError = (e as Error).message; }
  for (let attempt = 0; attempt < 8; attempt++) {
    if (unreachable.size === SERVERS.length) unreachable.clear();
    const up = SERVERS.filter((s) => !unreachable.has(s));
    const server = up[attempt % up.length];
    if (attempt > 1) await new Promise((r) => setTimeout(r, pauseMs));
    try {
      const res = await doFetch(server, { method: 'POST', body, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) { lastError = `HTTP ${res.status}`; continue; }
      const json = (await res.json()) as { elements: OsmElement[]; remark?: string };
      // Overpass reports a query that ran out of time or memory as a 200 with partial data.
      if (json.remark && /error/i.test(json.remark)) { lastError = json.remark; continue; }
      return splitByCell(parseElements(json.elements), cells);
    } catch (e) {
      lastError = (e as Error).message;
      if ((e as Error).name === 'TypeError') unreachable.add(server); // fetch's name for "no connection"
    }
  }
  throw new Error(lastError);
}
