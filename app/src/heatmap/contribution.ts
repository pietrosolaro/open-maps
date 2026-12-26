// Turns one of the user's walks into an anonymous heatmap contribution, in the browser.
// What leaves the device: which trails were walked, the ISO week, and a coarse start
// cell and time slot used only to spot people walking together (never published).
// No GPS points, no exact times.
import type { Coord, Walk, WalkSource } from '../walks/types.ts';
import { haversineM, isFootSport, isRunSport } from '../walks/types.ts';

export interface Contribution {
  /** Opaque per-walk key so re-sharing the same walk replaces rather than duplicates. */
  walkKey: string;
  /** Walkers and runners are counted separately. */
  kind: 'walk' | 'run';
  source: WalkSource;
  /** ISO week, e.g. "2026-W27". */
  week: string;
  trailIds: string[];
  /** Start of the trimmed walk on a ~1 km grid: [floor(lon*100), floor(lat*100)]. */
  startCell: [number, number];
  /** Start time in 30-minute slots since the Unix epoch. */
  startSlot: number;
}

export interface MatchTrail { id: string; coords: [number, number][] }

/** Removes a random 300–800 m from each end of the track, so the heatmap never points at
 * where someone starts or finishes (usually home or a car). */
export function trimEnds(coords: Coord[], rand = Math.random): Coord[] {
  const cut = () => 300 + rand() * 500;
  const startCut = cut(), endCut = cut();
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineM(coords[i - 1], coords[i]));
  const total = cum[cum.length - 1];
  if (total <= startCut + endCut) return [];
  return coords.filter((_, i) => cum[i] >= startCut && cum[i] <= total - endCut);
}

// Local flat projection in metres around a reference latitude; accurate to well under 1%
// over a few tens of km, which is all a hiking area needs.
function projector(lat0: number) {
  const k = Math.cos((lat0 * Math.PI) / 180) * 111320;
  return (c: Coord | [number, number]) => [c[0] * k, c[1] * 110540] as const;
}

function pointSegDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Trails the walk covered: a trail counts when at least `minFraction` of its length lies
 * within `toleranceM` of the track. Works on sparse tracks (e.g. Strava's simplified routes)
 * because it measures distance to track segments, not just points.
 */
export function matchTrails(track: Coord[], trails: MatchTrail[], toleranceM = 30, minFraction = 0.6): string[] {
  if (track.length < 2) return [];
  const proj = projector(track[0][1]);
  const pts = track.map(proj);
  const CELL = 100;
  const grid = new Map<string, number[]>();
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    for (let gx = Math.floor((Math.min(ax, bx) - toleranceM) / CELL); gx <= Math.floor((Math.max(ax, bx) + toleranceM) / CELL); gx++)
      for (let gy = Math.floor((Math.min(ay, by) - toleranceM) / CELL); gy <= Math.floor((Math.max(ay, by) + toleranceM) / CELL); gy++) {
        const key = gx + ',' + gy;
        (grid.get(key) ?? grid.set(key, []).get(key)!).push(i);
      }
  }
  const near = (x: number, y: number) =>
    (grid.get(Math.floor(x / CELL) + ',' + Math.floor(y / CELL)) ?? []).some((i) =>
      pointSegDist(x, y, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]) <= toleranceM);

  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const span = (v: number[]) => v.reduce(([a, b], x) => [Math.min(a, x), Math.max(b, x)], [Infinity, -Infinity]);
  const [x0, x1] = span(xs), [y0, y1] = span(ys);

  const out: string[] = [];
  for (const t of trails) {
    // A trail that never comes near the walk's bounding box can't match; skip the detailed check.
    const tp = t.coords.map(proj);
    if (!tp.some(([x, y]) => x >= x0 - 1000 && x <= x1 + 1000 && y >= y0 - 1000 && y <= y1 + 1000)) continue;
    let covered = 0, total = 0;
    for (let i = 1; i < t.coords.length; i++) {
      // Sample each trail segment every ~10 m so long straight segments count properly.
      const [ax, ay] = proj(t.coords[i - 1]), [bx, by] = proj(t.coords[i]);
      const len = Math.hypot(bx - ax, by - ay);
      const n = Math.max(1, Math.ceil(len / 10));
      for (let s = 0; s < n; s++) {
        const f = (s + 0.5) / n;
        if (near(ax + f * (bx - ax), ay + f * (by - ay))) covered += len / n;
      }
      total += len;
    }
    if (total > 0 && covered / total >= minFraction) out.push(t.id);
  }
  return out;
}

export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const year = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Strava's API agreement forbids pooling what comes through its API, so those walks are for the
 * user's own eyes only. Files, including someone's own Strava archive, are theirs to share. */
export const mayShare = (walk: Walk) => walk.source !== 'strava_api' && (walk.sport === 'unknown' || isFootSport(walk.sport));

/** The part of a walk that may be used at all: null when it may not be shared, has no date or is
 * too short to trim. */
export function shareablePart(walk: Walk, rand = Math.random): Coord[] | null {
  if (!walk.startTime || !mayShare(walk)) return null;
  const trimmed = trimEnds(walk.coords, rand);
  return trimmed.length >= 2 ? trimmed : null;
}

/** null when the shareable part follows no known trail. */
export function toContribution(walk: Walk, part: Coord[], trails: MatchTrail[]): Contribution | null {
  const trailIds = matchTrails(part, trails);
  if (!trailIds.length || !walk.startTime) return null;
  const start = new Date(walk.startTime);
  return {
    walkKey: walk.id,
    kind: isRunSport(walk.sport) ? 'run' : 'walk',
    source: walk.source,
    week: isoWeek(start),
    trailIds: trailIds.slice(0, 500),
    startCell: [Math.floor(part[0][0] * 100), Math.floor(part[0][1] * 100)],
    startSlot: Math.floor(start.getTime() / 1_800_000),
  };
}
