// Everything the hike finder needs to know about an area, from OpenStreetMap: what can be walked,
// what's worth walking to, where you can arrive, signed routes, and who looks after the land.
import type { Bbox } from '../osm/cells.ts';
import { postpass } from '../osm/fetch.ts';
import { sacLevel } from '../trails/trails.ts';

export type Pt = [number, number];
export interface Way {
  id: number; name: string; coords: Pt[];
  /** Somewhere you walk (path, track, steps), as opposed to a road you'd arrive on. */
  trail: boolean; track: boolean;
  /** A road with real traffic, as opposed to a lane or village street. */
  busy: boolean;
  steps: boolean;
  sac: string; visibility: string; closed: boolean;
  /** Ladders, cables, river crossings and permits that mappers have noted. */
  notes: string[];
}
export type DestKind = 'peak' | 'waterfall' | 'cave' | 'viewpoint' | 'hut' | 'lake' | 'ruins' | 'temple' | 'arch' | 'sight' | 'village';
export interface Dest { id: string; kind: DestKind; name: string; local: string; at: Pt; /** Metres from the point within which you've arrived. */ reach: number; famous: boolean;
  /** Languages the place is named in: the best open hint of how well known it is. */
  languages: number }
export interface Access { at: Pt; kind: 'parking' | 'transit' | 'village'; name: string }
export interface Signed { name: string; lines: Pt[][] }
export interface Park { name: string; website: string; ring: Pt[][][] }
export interface Area { box: Bbox; ways: Way[]; dests: Dest[]; access: Access[]; signed: Signed[]; parks: Park[] }

const ROADS = `'primary','secondary','tertiary','unclassified','residential','living_street','service'`;
const PATHS = `'path','track','steps','bridleway','footway'`;
const env = (b: Bbox) => `ST_MakeEnvelope(${b.map((v) => v.toFixed(5)).join(',')},4326)`;
const WAY_TAGS = `jsonb_strip_nulls(jsonb_build_object('highway',tags->'highway','sac',tags->'sac_scale','name',coalesce(tags->'name:en',tags->'name'),'foot',tags->'foot','access',tags->'access','vis',tags->'trail_visibility',
  'ladder',coalesce(tags->'ladder',tags->'rungs'),'rope',coalesce(tags->'safety_rope',tags->'via_ferrata_scale',tags->'assisted_trail'),'ford',tags->'ford'))`;
// Short footways are mostly city pavements and building entrances.
const PATHLIKE = `tags->>'highway' IN (${PATHS}) AND coalesce(tags->>'footway','') NOT IN ('sidewalk','crossing','access_aisle','traffic_island') AND coalesce(tags->>'indoor','no')='no'
  AND (tags->>'highway'<>'footway' OR length_m > 60 OR tags ? 'sac_scale' OR tags ? 'trail_visibility')`;

type Row = Awaited<ReturnType<typeof postpass>>[number];

export function toWay({ geometry: g, properties: p }: Row): Way | null {
  const t = p.t as Record<string, string | undefined>;
  if (!g || (g.type !== 'LineString' && g.type !== 'MultiLineString')) return null;
  const coords = (g.type === 'LineString' ? g.coordinates : g.coordinates.flat()) as Pt[];
  if (coords.length < 2) return null;
  const may = t.foot ?? t.access ?? '';
  const yes = (v?: string) => v !== undefined && v !== 'no';
  return {
    id: Number(p.osm_id), name: t.name ?? '', coords, trail: /^(path|track|steps|bridleway|footway)$/.test(t.highway ?? ''), track: t.highway === 'track', busy: /^(primary|secondary|tertiary)$/.test(t.highway ?? ''),
    steps: t.highway === 'steps', sac: sacLevel(t.sac), visibility: t.vis ?? '', closed: /^(no|private)$/.test(may),
    notes: [yes(t.ladder) ? 'ladder' : '', yes(t.rope) ? 'rope' : '', yes(t.ford) ? 'ford' : '', may === 'permit' ? 'permit' : ''].filter(Boolean),
  };
}

const KIND = `CASE WHEN tags->>'natural' IN ('peak','volcano') THEN 'peak' WHEN tags->>'waterway'='waterfall' OR tags->>'natural'='waterfall' THEN 'waterfall' WHEN tags->>'natural'='cave_entrance' THEN 'cave'
  WHEN tags->>'natural'='arch' THEN 'arch' WHEN tags->>'tourism' IN ('alpine_hut','wilderness_hut') THEN 'hut' WHEN tags->>'tourism'='viewpoint' THEN 'viewpoint'
  WHEN tags->>'natural'='water' THEN 'lake' WHEN tags->>'amenity'='place_of_worship' THEN 'temple' WHEN tags ? 'historic' THEN 'ruins' ELSE 'sight' END`;
const FAMOUS = `(tags ? 'wikidata' OR tags ? 'wikipedia')`;

// Two plain queries. Asking the server which roads meet a path takes it far too long, so that's done here.
const pathsSql = (b: Bbox) => `SELECT osm_id, ${WAY_TAGS} AS t, geom FROM postpass_line WHERE osm_type='W' AND geom && ${env(b)} AND ${PATHLIKE}`;
const roadsSql = (b: Bbox) => `SELECT osm_id, jsonb_build_object('highway',tags->'highway','name',coalesce(tags->'name:en',tags->'name'),'access',tags->'access','foot',tags->'foot') AS t, geom FROM postpass_line
  WHERE osm_type='W' AND geom && ${env(b)} AND tags->>'highway' IN (${ROADS}) AND NOT (tags->>'highway'='service' AND tags ? 'service')`;

/** Paths, plus the roads that touch one. */
export function joinRoads(paths: Way[], roads: Way[]): Way[] {
  const on = new Set(paths.flatMap((w) => w.coords.map((p) => p.join())));
  return [...paths, ...roads.filter((r) => r.coords.some((p) => on.has(p.join())))];
}

export const placesSql = (b: Bbox) => `SELECT osm_type, osm_id, ${KIND} AS kind, coalesce(tags->>'name:en',tags->>'name') AS name, tags->>'name' AS local, ${FAMOUS} AS famous, (SELECT count(*) FROM jsonb_object_keys(tags) k WHERE k LIKE 'name:%') AS languages,
    CASE WHEN ST_Dimension(geom)=2 THEN sqrt(ST_Area(geom::geography)/3.14) ELSE 0 END AS radius, ST_Centroid(geom) AS geom
  FROM postpass_pointpolygon WHERE geom && ${env(b)} AND tags ? 'name' AND (tags->>'natural' IN ('peak','volcano','waterfall','cave_entrance','arch') OR tags->>'waterway'='waterfall'
    OR tags->>'tourism' IN ('viewpoint','alpine_hut','wilderness_hut') OR (tags->>'natural'='water' AND coalesce(tags->>'water','lake') IN ('lake','lagoon','pond','reservoir') AND ST_Area(geom) BETWEEN 0.0000005 AND 0.0004 AND ${FAMOUS})
    OR (tags->>'historic' IN ('ruins','castle','archaeological_site','fort','monastery') AND ${FAMOUS}) OR (tags->>'amenity'='place_of_worship' AND ${FAMOUS}) OR (tags->>'tourism'='attraction' AND NOT tags ? 'building' AND NOT tags ? 'attraction'))
  UNION ALL SELECT osm_type, osm_id, CASE WHEN tags->>'amenity'='parking' THEN 'parking' WHEN tags ? 'place' THEN 'village' ELSE 'transit' END, coalesce(tags->>'name:en',tags->>'name'), '', false, 0, 0, ST_Centroid(geom)
  FROM postpass_pointpolygon WHERE geom && ${env(b)} AND ((tags->>'amenity'='parking' AND coalesce(tags->>'access','yes') NOT IN ('private','no','customers')) OR tags->>'highway'='bus_stop' OR tags->>'railway' IN ('station','halt','tram_stop') OR tags->>'aerialway'='station'
    OR (tags->>'place' IN ('village','hamlet','town','suburb') AND tags ? 'name'))`;

// Clipped on the server: some routes cross whole continents.
export const signedSql = (b: Bbox) => `SELECT 'route' AS kind, concat_ws(' ', tags->>'ref', nullif(coalesce(tags->>'name:en',tags->>'name'), tags->>'ref')) AS name, '' AS website, ST_ClipByBox2D(geom,${env(b)}) AS geom
  FROM postpass_line WHERE osm_type='R' AND geom && ${env(b)} AND tags->>'route' IN ('hiking','foot')
  UNION ALL SELECT 'park', coalesce(tags->>'name:en',tags->>'name'), coalesce(tags->>'website',tags->>'contact:website',''), ST_Simplify(ST_ClipByBox2D(geom,${env(b)}),0.0005)
  FROM postpass_polygon WHERE geom && ${env(b)} AND tags ? 'name' AND (tags->>'boundary'='national_park' OR tags->>'leisure'='nature_reserve' OR (tags->>'boundary'='protected_area' AND tags->>'protect_class' IN ('1','1a','1b','2','4','5')))`;

export function toLandUse(rows: Row[]): { signed: Signed[]; parks: Park[] } {
  const signed: Signed[] = [], parks: Park[] = [];
  for (const { geometry, properties: p } of rows) {
    const lines: Pt[][] = [], polys: Pt[][][] = [];
    const walk = (g: GeoJSON.Geometry | null) => {
      if (!g) return;
      if (g.type === 'GeometryCollection') g.geometries.forEach(walk);
      else if (g.type === 'LineString') lines.push(g.coordinates as Pt[]);
      else if (g.type === 'MultiLineString') lines.push(...(g.coordinates as Pt[][]));
      else if (g.type === 'Polygon') polys.push(g.coordinates as Pt[][]);
      else if (g.type === 'MultiPolygon') polys.push(...(g.coordinates as Pt[][][]));
    };
    walk(geometry);
    const name = String(p.name ?? '');
    if (p.kind === 'route' && lines.length) signed.push({ name, lines });
    const ring = polys.filter((r) => r[0]?.length > 2);
    if (p.kind === 'park' && ring.length) parks.push({ name, website: /^https?:\/\//.test(String(p.website)) ? String(p.website) : '', ring });
  }
  return { signed, parks };
}

const REACH: Partial<Record<DestKind, number>> = { peak: 80, hut: 60, waterfall: 120, viewpoint: 60 };

const list = (rows: Row[]): Way[] => [...new Map(rows.map(toWay).filter((w) => w !== null).map((w) => [w.id, w])).values()];

/** How far to look, in km: further where few paths are mapped, so the data stays small in cities. */
export async function reachAround(centre: Pt): Promise<number> {
  try {
    const [row] = await postpass(`SELECT count(*) AS n, NULL::geometry AS geom FROM postpass_line WHERE osm_type='W' AND geom && ${env(boxAround(centre, 15))} AND tags->>'highway' IN ('path','track','footway','steps')`);
    return Number(row.properties.n) < 9000 ? 15 : 10;
  } catch { return 10; }
}

export async function loadArea(box: Bbox): Promise<Area> {
  const [paths, roads, places, land] = await Promise.all([postpass(pathsSql(box)), postpass(roadsSql(box)), postpass(placesSql(box)), postpass(signedSql(box)).catch(() => [])]);
  const dests: Dest[] = [], access: Access[] = [], seen = new Set<string>();
  for (const { geometry, properties: p } of places) {
    if (geometry?.type !== 'Point') continue;
    const at = geometry.coordinates as Pt, kind = String(p.kind), name = String(p.name ?? '');
    if (kind === 'parking' || kind === 'transit' || kind === 'village') { access.push({ at, kind, name }); continue; }
    const id = String(p.osm_type).toLowerCase() + p.osm_id;
    if (seen.has(id)) continue;
    seen.add(id);
    dests.push({ id, kind: kind as DestKind, name, local: p.local && p.local !== name ? String(p.local) : '', at, reach: (REACH[kind as DestKind] ?? 80) + Number(p.radius ?? 0) * 1.3, famous: Boolean(p.famous), languages: Number(p.languages ?? 0) });
  }
  return { box, ways: joinRoads(list(paths), list(roads)), dests, access, ...toLandUse(land) };
}

/** Walkable ways along a line, for checking a hike someone sent. */
export async function waysAlong(line: Pt[]): Promise<Way[]> {
  const xs = line.map((p) => p[0]), ys = line.map((p) => p[1]);
  const b: Bbox = [Math.min(...xs) - 0.001, Math.min(...ys) - 0.001, Math.max(...xs) + 0.001, Math.max(...ys) + 0.001];
  const text = line.map(([x, y]) => `${x.toFixed(5)} ${y.toFixed(5)}`).join(',');
  const rows = await postpass(`SELECT osm_id, ${WAY_TAGS} AS t, geom FROM postpass_line WHERE osm_type='W' AND geom && ${env(b)} AND ((${PATHLIKE}) OR tags->>'highway' IN (${ROADS},'cycleway','pedestrian'))
    AND ST_DWithin(geom, ST_GeomFromText('LINESTRING(${text})',4326), 0.00025)`);
  return rows.map(toWay).filter((w) => w !== null);
}
export async function signedAlong(line: Pt[]): Promise<{ signed: Signed[]; parks: Park[] }> {
  const xs = line.map((p) => p[0]), ys = line.map((p) => p[1]);
  return toLandUse(await postpass(signedSql([Math.min(...xs) - 0.001, Math.min(...ys) - 0.001, Math.max(...xs) + 0.001, Math.max(...ys) + 0.001])));
}
export const boxAround = ([lon, lat]: Pt, km: number): Bbox => { const y = km / 111.2, x = y / Math.cos((lat * Math.PI) / 180); return [lon - x, lat - y, lon + x, lat + y]; };
