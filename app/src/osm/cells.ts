// The world is loaded in square cells: standard web map tiles at zoom 12 (about 7 km wide in
// the Alps). A cell is fetched once, then kept, so panning around doesn't refetch.
export const CELL_ZOOM = 12;

export type CellKey = string; // "x/y"
/** [west, south, east, north] */
export type Bbox = [number, number, number, number];

const lonToX = (lon: number, N: number) => Math.floor(((lon + 180) / 360) * N);
function latToY(lat: number, N: number): number {
  const r = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
  return Math.max(0, Math.min(N - 1, Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * N)));
}
const yToLat = (y: number, N: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / N))) * 180) / Math.PI;
const xToLon = (x: number, N: number) => (x / N) * 360 - 180;

/** Cells covering a box. Longitudes beyond ±180 (map wrapped around) come back normalised. */
export function cellsFor([w, s, e, n]: Bbox, zoom = CELL_ZOOM): CellKey[] {
  const N = 2 ** zoom;
  const out: CellKey[] = [];
  for (let x = lonToX(w, N); x <= lonToX(e, N); x++)
    for (let y = latToY(n, N); y <= latToY(s, N); y++) out.push(`${((x % N) + N) % N}/${y}`);
  return [...new Set(out)];
}

export function cellBbox(key: CellKey, zoom = CELL_ZOOM): Bbox {
  const N = 2 ** zoom;
  const [x, y] = key.split('/').map(Number);
  return [xToLon(x, N), yToLat(y + 1, N), xToLon(x + 1, N), yToLat(y, N)];
}

export const cellOf = (lon: number, lat: number): CellKey => cellsFor([lon, lat, lon, lat])[0];

/** Cells a track passes through, sampling long gaps so sparse tracks don't skip any. */
export function cellsAlong(coords: readonly (readonly number[])[]): CellKey[] {
  const out = new Set<CellKey>();
  coords.forEach((c, i) => {
    const p = coords[i - 1] ?? c;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(c[0] - p[0]), Math.abs(c[1] - p[1])) / 0.02));
    for (let s = 1; s <= steps; s++) out.add(cellOf(p[0] + ((c[0] - p[0]) * s) / steps, p[1] + ((c[1] - p[1]) * s) / steps));
  });
  return [...out];
}

export const intersects = (a: Bbox, b: Bbox) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
