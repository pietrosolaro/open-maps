/** Where a walk came from. Kept on every walk so later rules (e.g. which walks may feed
 * the public heatmap) can be decided per source without re-importing anything. */
export type WalkSource = 'file' | 'strava_archive' | 'strava_api' | 'apple_health';

/** [lon, lat] or [lon, lat, elevation in metres] */
export type Coord = [number, number] | [number, number, number];

export interface Walk {
  /** Stable id: source + the source's own id (or a hash of the file), so re-imports dedupe. */
  id: string;
  source: WalkSource;
  name: string;
  /** Normalised activity type, e.g. "hike", "walk". */
  sport: string;
  /** ISO 8601, or null when the file has no timestamps. */
  startTime: string | null;
  distanceM: number;
  coords: Coord[];
  /** True when coords are a simplified preview (e.g. Strava's summary polyline) and the
   * full-resolution track still has to be fetched. */
  preview?: boolean;
}

/** Activity types we import. Everything else (rides, swims, treadmill runs) is skipped. */
const WALK_SPORTS = new Set(['hike', 'walk', 'mountaineering', 'snowshoe']);
const RUN_SPORTS = new Set(['run', 'trailrun']);

export function normaliseSport(raw: string | null | undefined): string {
  const s = (raw ?? '').toLowerCase().replace(/[^a-z]/g, '');
  if (s === 'hiking') return 'hike';
  if (s === 'walking') return 'walk';
  if (s === 'running') return 'run';
  if (s === 'trailrunning') return 'trailrun';
  return s || 'unknown';
}

export const isRunSport = (raw: string | null | undefined) => RUN_SPORTS.has(normaliseSport(raw));
/** Walks, hikes and runs. */
export const isFootSport = (raw: string | null | undefined) => WALK_SPORTS.has(normaliseSport(raw)) || isRunSport(raw);

const R = 6371008.8;
export function haversineM(a: Coord, b: Coord): number {
  const toRad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * toRad;
  const dLon = (b[0] - a[0]) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * toRad) * Math.cos(b[1] * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function trackLengthM(coords: Coord[]): number {
  let d = 0;
  for (let i = 1; i < coords.length; i++) d += haversineM(coords[i - 1], coords[i]);
  return d;
}

/** Google encoded polyline (precision 5), as used by Strava's map.summary_polyline. */
export function decodePolyline(str: string): Coord[] {
  const out: Coord[] = [];
  let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, byte: number;
      do {
        byte = str.charCodeAt(i++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >> 1) : result >> 1;
      if (which === 0) lat += delta; else lon += delta;
    }
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}
