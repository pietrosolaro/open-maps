// Route planning on Valhalla, OpenStreetMap's community routing server, plus what Komoot
// doesn't tell you: how hard each stretch is rated and how far its map data can be trusted.
import { type Coord, haversineM } from '../walks/types.ts';
import { ageYears, sacLevel } from '../trails/trails.ts';

const SERVER = 'https://valhalla1.openstreetmap.de';

export type Point = [number, number]; // lon, lat

/** A stretch of the route on one OSM way. */
export interface Stretch {
  wayId: number;
  from: number; // index into route coords
  to: number;
  metres: number;
  sac: string;
  /** Path-like ways, where a missing difficulty rating matters; roads and pavements are not. */
  trail: boolean;
  /** null while unknown (OpenStreetMap didn't answer). */
  edits: number | null;
  edited: string;
}

export interface Route {
  coords: Coord[];
  metres: number;
  up: number;
  down: number;
  minutes: number;
  /** One per pair of points: the stages of a multi-day trip. */
  stages: { metres: number; up: number; down: number; minutes: number }[];
  /** null when the per-stretch details couldn't be loaded. */
  stretches: Stretch[] | null;
  /** Points the route doesn't actually reach, with the gap in metres. */
  missed: { index: number; metres: number }[];
}

export function decodePolyline6(str: string): Point[] {
  const out: Point[] = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let shift = 0, result = 0, byte: number;
    do { byte = str.charCodeAt(i++) - 63; result |= (byte & 31) << shift; shift += 5; } while (byte >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < str.length) { lat += next(); lon += next(); out.push([lon / 1e6, lat / 1e6]); }
  return out;
}

/** Adds heights sampled every `step` metres along the line to each of its points. */
export function withElevation(line: Point[], heights: (number | null)[], step: number): Coord[] {
  const h = heights.filter((v): v is number => v !== null);
  if (h.length < 2 || h.length !== heights.length) return line;
  let d = 0;
  return line.map((p, i): Coord => {
    if (i) d += haversineM(line[i - 1], p);
    const x = Math.min(d / step, h.length - 1), k = Math.min(Math.floor(x), h.length - 2);
    return [p[0], p[1], Math.round((h[k] + (h[k + 1] - h[k]) * (x - k)) * 10) / 10];
  });
}

/** Total climb and descent. Changes under 5 m are treated as noise in the height data. */
export function climb(coords: Coord[], threshold = 5): { up: number; down: number } {
  let up = 0, down = 0, ref: number | undefined;
  for (const c of coords) {
    const e = c[2];
    if (e === undefined) continue;
    if (ref === undefined) { ref = e; continue; }
    if (e - ref >= threshold) { up += e - ref; ref = e; }
    else if (ref - e >= threshold) { down += ref - e; ref = e; }
  }
  return { up: Math.round(up), down: Math.round(down) };
}

/** Hiking time by the DIN 33466 rule used on European signposts: 4 km/h on the flat, 300 m/h up,
 * 500 m/h down; the larger of the two parts plus half the smaller. Breaks not included. */
export function hikingMinutes(metres: number, up: number, down: number): number {
  const flat = metres / 4000, vertical = up / 300 + down / 500;
  return Math.round((Math.max(flat, vertical) + Math.min(flat, vertical) / 2) * 60);
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${SERVER}/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const e = (await res.json().catch(() => ({}))) as { error_code?: number };
    throw new Error(
      e.error_code === 442 ? 'No walkable route between these points at this difficulty. Try a higher limit or move a point.'
        : e.error_code === 171 ? 'One of the points isn’t near any mapped path. Move it closer to a trail.'
          : e.error_code === 154 ? 'That’s too far for one route. Try a shorter one.'
            : res.status === 429 ? 'The free route server is busy. Try again in a minute.'
              : 'The route server couldn’t plan this. Try again or move a point.');
  }
  return (await res.json()) as T;
}

interface Trip { legs: { shape: string; elevation?: (number | null)[]; elevation_interval?: number }[] }

export function tripToRoute(trip: Trip, points: Point[]): { route: Route; shapes: string[] } {
  const coords: Coord[] = [];
  const missed: Route['missed'] = [];
  const check = (index: number, at: Coord) => {
    const metres = Math.round(haversineM(points[index], at));
    // The planner silently moves a point it can't reach within the difficulty limit.
    if (metres > 100 && !missed.some((m) => m.index === index)) missed.push({ index, metres });
  };
  const lengthOf = (c: Coord[]) => c.reduce((sum, p, i) => sum + (i ? haversineM(c[i - 1], p) : 0), 0);
  const stats = (c: Coord[]) => { const m = lengthOf(c), v = climb(c); return { metres: Math.round(m), ...v, minutes: hikingMinutes(m, v.up, v.down) }; };
  const stages: Route['stages'] = [];
  trip.legs.forEach((leg, i) => {
    const part = withElevation(decodePolyline6(leg.shape), leg.elevation ?? [], leg.elevation_interval ?? 30);
    check(i, part[0]);
    check(i + 1, part[part.length - 1]);
    stages.push(stats(part));
    coords.push(...(i ? part.slice(1) : part));
  });
  return {
    route: { coords, ...stats(coords), stages, stretches: null, missed },
    shapes: trip.legs.map((l) => l.shape),
  };
}

export async function planRoutes(points: Point[], maxSac: number): Promise<Route[]> {
  const costing_options = { pedestrian: { max_hiking_difficulty: maxSac } };
  const r = await post<{ trip: Trip; alternates?: { trip: Trip }[] }>('route', {
    locations: points.map(([lon, lat]) => ({ lon, lat })), costing: 'pedestrian', costing_options,
    alternates: points.length === 2 ? 2 : 0, elevation_interval: 30, directions_type: 'none',
  });
  const out: Route[] = [];
  for (const trip of [r.trip, ...(r.alternates ?? []).map((a) => a.trip)]) {
    const { route, shapes } = tripToRoute(trip, points);
    try { route.stretches = await loadStretches(shapes, route.coords); } catch { /* shown as unknown */ }
    out.push(route);
  }
  return out;
}

interface Edge { way_id: number; sac_scale?: number; use?: string; begin_shape_index: number; end_shape_index: number }

const TRAIL_USES = new Set(['path', 'footway', 'mountain_bike', 'bridleway', 'track', 'steps']);

async function loadStretches(shapes: string[], coords: Coord[]): Promise<Stretch[]> {
  const out: Stretch[] = [];
  let offset = 0;
  for (const encoded_polyline of shapes) {
    const r = await post<{ edges: Edge[] }>('trace_attributes', {
      encoded_polyline, shape_match: 'edge_walk', costing: 'pedestrian', costing_options: { pedestrian: { max_hiking_difficulty: 6 } },
      filters: { action: 'include', attributes: ['edge.way_id', 'edge.sac_scale', 'edge.use', 'edge.begin_shape_index', 'edge.end_shape_index'] },
    });
    for (const e of r.edges) {
      const from = e.begin_shape_index + offset, to = e.end_shape_index + offset;
      const last = out[out.length - 1];
      let metres = 0;
      for (let i = from + 1; i <= to; i++) metres += haversineM(coords[i - 1], coords[i]);
      if (last?.wayId === e.way_id && last.to === from) { last.to = to; last.metres += metres; continue; }
      out.push({ wayId: e.way_id, from, to, metres, sac: e.sac_scale ? String(e.sac_scale) : '', trail: TRAIL_USES.has(e.use ?? ''), edits: null, edited: '' });
    }
    offset += decodePolyline6(encoded_polyline).length - 1;
  }
  await addTrust(out);
  return out;
}

interface OsmWay { id: number; version: number; timestamp: string; tags?: Record<string, string> }

/** Looks up when and how often each way was edited, and its current difficulty tag. */
async function addTrust(stretches: Stretch[]) {
  const ids = [...new Set(stretches.map((s) => s.wayId))];
  const ways = new Map<number, OsmWay>();
  for (let i = 0; i < ids.length; i += 150) {
    try {
      const res = await fetch(`https://api.openstreetmap.org/api/0.6/ways.json?ways=${ids.slice(i, i + 150).join(',')}`);
      if (res.ok) for (const w of ((await res.json()) as { elements: OsmWay[] }).elements) ways.set(w.id, w);
    } catch { /* leave as unknown */ }
  }
  for (const s of stretches) {
    const w = ways.get(s.wayId);
    if (!w) continue;
    s.edits = w.version;
    s.edited = w.timestamp.slice(0, 10);
    if (!w.tags) continue;
    s.sac = sacLevel(w.tags.sac_scale);
    s.trail = s.sac !== '' || /^(path|bridleway|steps)$/.test(w.tags.highway ?? '') || (w.tags.highway === 'track' && !/^grade[12]$/.test(w.tags.tracktype ?? ''));
  }
}

export interface RouteSummary {
  /** Metres per SAC level; 'road' for roads and pavements, '' for unrated trails. */
  bySac: Record<string, number>;
  hardest: string;
  unratedMetres: number;
  /** Share (0–1) of the distance whose data was edited at least twice and within 5 years. */
  trusted: number | null;
}

export function summarise(route: Route, now = new Date()): RouteSummary | null {
  if (!route.stretches) return null;
  const bySac: Record<string, number> = {};
  let ok = 0, known = 0, hardest = '';
  for (const s of route.stretches) {
    const key = s.sac || (s.trail ? '' : 'road');
    bySac[key] = (bySac[key] ?? 0) + s.metres;
    if (s.sac > hardest) hardest = s.sac;
    if (s.edits !== null) { known += s.metres; if (s.edits >= 2 && ageYears(s.edited, now) <= 5) ok += s.metres; }
  }
  return { bySac, hardest, unratedMetres: bySac[''] ?? 0, trusted: known > 0 ? ok / known : null };
}
