// Where is it good to run? There is no open equivalent of Strava's heatmap, so this estimates it
// from the map: traffic-free, by water, in greenery, on a signed route, away from big roads, and
// part of a network long enough to be worth it. It is an estimate, not a count of runners, and
// the interface says so.
import { type CellKey, cellBbox } from '../osm/cells.ts';
import { postpass } from '../osm/fetch.ts';
import { trackLengthM } from '../walks/types.ts';
import { Areas, NearLines } from './near.ts';

type Pt = [number, number];
export interface RunWay { id: string; name: string; highway: string; surface: string; lit: string; coords: Pt[] }
export interface Around { kind: 'water' | 'green' | 'busy' | 'route'; name: string; lines: Pt[][]; polygons: Pt[][][] }
export interface RunCell { ways: RunWay[]; around: Around[] }

const ROUTES = `('hiking','foot','running','walking','fitness_trail')`;
const boxOf = (cell: CellKey) => `ST_MakeEnvelope(${cellBbox(cell).map((v) => v.toFixed(5)).join(',')},4326)`;

// Pavements are left out, except long named ones: that's how Copacabana's promenade is mapped.
const waysSql = (box: string) => `SELECT osm_id, jsonb_build_object('highway',tags->'highway','name',tags->'name','surface',tags->'surface','lit',tags->'lit') AS tags, geom
  FROM postpass_line WHERE osm_type='W' AND geom && ${box} AND length_m > 25
  AND tags->>'highway' IN ('footway','path','pedestrian','track','cycleway','living_street','bridleway')
  AND (coalesce(tags->>'footway','') NOT IN ('sidewalk','crossing','traffic_island','access_aisle') OR (tags->>'footway'='sidewalk' AND tags ? 'name' AND length_m > 1000))
  AND coalesce(tags->>'indoor','no')='no' AND coalesce(tags->>'foot','yes')<>'no'
  AND coalesce(tags->>'access','yes') NOT IN ('no','private')`;

// Some of the best runs are quiet streets round a lake, so those count too, just never as "great".
const lakesideSql = (box: string) => `WITH water AS MATERIALIZED (SELECT ST_Simplify(ST_ClipByBox2D(geom,ST_Expand(${box},0.001)),0.00005) AS geom FROM postpass_polygon WHERE geom && ${box} AND tags->>'natural'='water' AND area_m2 > 50000),
  street AS MATERIALIZED (SELECT osm_id, tags, geom FROM postpass_line WHERE osm_type='W' AND geom && ${box} AND length_m > 25 AND tags->>'highway' IN ('residential','unclassified','service','tertiary')
    AND coalesce(tags->>'service','')='' AND coalesce(tags->>'foot','yes')<>'no' AND coalesce(tags->>'access','yes') NOT IN ('no','private'))
  SELECT osm_id, jsonb_build_object('highway',tags->'highway','name',tags->'name','surface',tags->'surface','lit',tags->'lit') AS tags, geom FROM street
  WHERE EXISTS (SELECT 1 FROM water w WHERE w.geom && ST_Expand(street.geom,0.0004) AND ST_DWithin(w.geom, ST_LineInterpolatePoint(ST_GeometryN(street.geom,1),0.5), 0.0004))`;
const STREET = /^(residential|unclassified|service|tertiary|living_street)$/;

// Clipped and simplified on the server: whole lakes and rivers would be megabytes.
const aroundSql = (box: string) => `SELECT CASE WHEN tags->>'natural' IN ('water','beach') THEN 'water' ELSE 'green' END AS kind, tags->>'name' AS name, ST_Simplify(ST_ClipByBox2D(geom,${box}),0.00008) AS geom
  FROM postpass_polygon WHERE geom && ${box} AND area_m2 > 8000
  AND (tags->>'natural' IN ('water','beach','wood','heath') OR tags->>'leisure' IN ('park','nature_reserve','garden') OR tags->>'landuse' IN ('forest','recreation_ground'))
  UNION ALL SELECT CASE WHEN osm_type='R' THEN 'route' WHEN tags ? 'highway' THEN 'busy' ELSE 'water' END AS kind, tags->>'name' AS name, ST_Simplify(ST_ClipByBox2D(geom,${box}),0.00005) AS geom
  FROM postpass_line WHERE geom && ${box} AND (tags->>'highway' IN ('motorway','trunk','primary','secondary') OR tags->>'waterway' IN ('river','canal') OR tags->>'natural'='coastline'
  OR (osm_type='R' AND tags->>'route' IN ${ROUTES}))`;

/** Signed walking routes crossing a square, for the hiking view. */
export async function fetchRoutes(cell: CellKey): Promise<Around[]> {
  const box = boxOf(cell);
  return toAround(await postpass(`SELECT 'route' AS kind, concat_ws(' ', tags->>'ref', nullif(tags->>'name', tags->>'ref')) AS name, ST_Simplify(ST_ClipByBox2D(geom,${box}),0.00003) AS geom FROM postpass_line WHERE osm_type='R' AND geom && ${box} AND tags->>'route' IN ${ROUTES}`));
}

interface Feature { geometry: GeoJSON.Geometry | null; properties: Record<string, unknown> }

export function toAround(features: Feature[]): Around[] {
  const out: Around[] = [];
  for (const { geometry: g, properties: p } of features) {
    const lines: Pt[][] = [], polygons: Pt[][][] = [];
    const walk = (x: GeoJSON.Geometry | null) => {
      if (!x) return;
      if (x.type === 'GeometryCollection') x.geometries.forEach(walk);
      else if (x.type === 'LineString') lines.push(x.coordinates as Pt[]);
      else if (x.type === 'MultiLineString') lines.push(...(x.coordinates as Pt[][]));
      else if (x.type === 'Polygon') polygons.push(x.coordinates as Pt[][]);
      else if (x.type === 'MultiPolygon') polygons.push(...(x.coordinates as Pt[][][]));
    };
    walk(g);
    const nonEmpty = polygons.filter((r) => r[0]?.length);
    if (lines.length || nonEmpty.length) out.push({ kind: p.kind as Around['kind'], name: (p.name as string | null) ?? '', lines, polygons: nonEmpty });
  }
  return out;
}

/** Just the paths and lakeside streets, for matching someone's runs to them. */
export async function fetchRunWays(cell: CellKey): Promise<{ id: string; coords: Pt[] }[]> {
  const box = boxOf(cell);
  return toWays((await Promise.all([postpass(waysSql(box)), postpass(lakesideSql(box))])).flat());
}

function toWays(features: Feature[]): RunWay[] {
  return features.flatMap((f): RunWay[] => {
    const t = f.properties.tags as Record<string, string | null>, g = f.geometry as GeoJSON.MultiLineString | GeoJSON.LineString;
    const coords = (g.type === 'LineString' ? g.coordinates : g.coordinates.flat()) as Pt[];
    return coords.length < 2 ? [] : [{ id: 'w' + f.properties.osm_id, name: t.name ?? '', highway: t.highway ?? '', surface: t.surface ?? '', lit: t.lit ?? '', coords }];
  });
}

export async function fetchRunCell(cell: CellKey): Promise<RunCell> {
  const box = boxOf(cell);
  const [paths, lakeside, around] = await Promise.all([postpass(waysSql(box)), postpass(lakesideSql(box)), postpass(aroundSql(box))]);
  return {
    ways: toWays([...paths, ...lakeside]),
    around: toAround(around),
  };
}

export type Level = 'great' | 'good' | 'ok';
export interface RunStretch extends RunWay { metres: number; water: boolean; green: boolean; busy: boolean; street: boolean; route: string | null; level: Level; network: RunNetwork }
/** Paths that join up, so you can keep going without leaving them. */
export interface RunNetwork { name: string; metres: number; ways: RunStretch[]; water: boolean; green: boolean; worth: number }

export function rateRunning(cells: RunCell[]): { ways: RunStretch[]; networks: RunNetwork[] } {
  const water = new NearLines(), busy = new NearLines(), route = new NearLines(), pond = new Areas(), green = new Areas();
  for (const a of cells.flatMap((c) => c.around)) {
    const lines = a.kind === 'water' ? water : a.kind === 'busy' ? busy : a.kind === 'route' ? route : null;
    for (const l of a.lines) lines?.add(l, a.name);
    for (const p of a.polygons) {
      if (a.kind === 'water') { water.add(p[0], a.name); pond.add(p, a.name); }
      if (a.kind === 'green') green.add(p, a.name);
    }
  }

  const ways = [...new Map(cells.flatMap((c) => c.ways).map((w) => [w.id, w])).values()];
  const base = ways.map((w) => {
    const pts = sample(w.coords), names = new Map<string, number>();
    const share = (f: (p: Pt) => string | null) => {
      let n = 0;
      for (const p of pts) { const hit = f(p); if (hit !== null) n++; if (hit) names.set(hit, (names.get(hit) ?? 0) + 1); }
      return n / pts.length;
    };
    const street = STREET.test(w.highway);
    const isWater = share((p) => pond.find(p) ?? water.find(p, 40)) >= 0.5;
    const isGreen = share((p) => green.find(p)) >= 0.5;
    const isBusy = pts.filter((p) => busy.find(p, 18) !== null).length / pts.length >= 0.5;
    const onRoute = pts.filter((p) => route.find(p, 12) !== null).length / pts.length >= 0.6;
    const score = 1 + (isWater ? 2 : 0) + (isGreen ? 2 : 0) + (onRoute ? 1.5 : 0) - (isBusy ? 2 : 0) - (street ? 1 : 0);
    return { w, names, metres: trackLengthM(w.coords), isWater, isGreen, isBusy, onRoute, street, score };
  });

  // Join ways that share a point. Only pleasant ones, or every city would be one big network.
  const parent = base.map((_, i) => i);
  const root = (i: number): number => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const seen = new Map<string, number>();
  base.forEach((b, i) => {
    if (b.score < 2) return;
    for (const p of b.w.coords) {
      const k = `${p[0].toFixed(6)},${p[1].toFixed(6)}`, other = seen.get(k);
      if (other === undefined) seen.set(k, i); else parent[root(i)] = root(other);
    }
  });

  const networks = new Map<number, RunNetwork>(), names = new Map<number, Map<string, number>>();
  base.forEach((b, i) => {
    const r = root(i);
    if (!networks.has(r)) { networks.set(r, { name: '', metres: 0, ways: [], water: false, green: false, worth: 0 }); names.set(r, new Map()); }
    networks.get(r)!.metres += b.metres;
    for (const [n, c] of b.names) names.get(r)!.set(n, (names.get(r)!.get(n) ?? 0) + c);
    if (b.w.name) names.get(r)!.set(b.w.name, (names.get(r)!.get(b.w.name) ?? 0) + b.metres / 60);
  });

  const out = base.map((b, i): RunStretch => {
    const network = networks.get(root(i))!;
    const score = b.score + (network.metres >= 3000 ? 2 : network.metres >= 1000 ? 1 : network.metres < 300 ? -1 : 0);
    const level: Level = score >= 5 && !b.street ? 'great' : score >= 3 ? 'good' : 'ok';
    const s: RunStretch = { ...b.w, metres: b.metres, water: b.isWater, green: b.isGreen, busy: b.isBusy, street: b.street, route: b.onRoute ? route.find(b.w.coords[Math.floor(b.w.coords.length / 2)], 12) ?? '' : null, level, network };
    network.ways.push(s);
    if (level !== 'ok') network.worth += b.metres * score;
    return s;
  });
  for (const [r, n] of networks) {
    n.name = [...names.get(r)!].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    n.water = n.ways.reduce((s, w) => s + (w.water ? w.metres : 0), 0) > n.metres * 0.3;
    n.green = n.ways.reduce((s, w) => s + (w.green ? w.metres : 0), 0) > n.metres * 0.3;
  }
  return { ways: out, networks: samePlace([...networks.values()]).filter((n) => n.metres >= 800 && n.worth > 0).sort((a, b) => b.worth - a.worth) };
}

/** A lake or park is one place to run even where its paths are cut by a road crossing: joins
 * networks with the same name that come within 200 m of each other. Only for the list; how
 * far you can go without a break still decides each path's rating. */
function samePlace(networks: RunNetwork[]): RunNetwork[] {
  const out: { n: RunNetwork; near: NearLines }[] = [];
  for (const n of [...networks].sort((a, b) => b.metres - a.metres)) {
    const home = n.name ? out.find((o) => o.n.name === n.name && n.ways.some((w) => w.coords.some((p) => o.near.find(p, 200) !== null))) : undefined;
    if (home) {
      home.n = { ...home.n, metres: home.n.metres + n.metres, worth: home.n.worth + n.worth, ways: [...home.n.ways, ...n.ways], water: home.n.water || n.water, green: home.n.green || n.green };
      for (const w of n.ways) home.near.add(w.coords);
    } else {
      const near = new NearLines();
      if (n.name) for (const w of n.ways) near.add(w.coords);
      out.push({ n, near });
    }
  }
  return out.map((o) => o.n);
}

/** Points along a line, about every 30 m, at least one. */
function sample(line: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], n = Math.max(1, Math.round(trackLengthM([a, b]) / 30));
    for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}
