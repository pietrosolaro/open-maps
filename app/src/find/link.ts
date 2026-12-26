// A hike inside a link: the friend who opens it needs no account and no server of ours.
// The link carries the route and the plan, never our verdict. That's worked out again on opening,
// so nobody can send a link that claims a bad route is well proven.
import { climb, hikingMinutes } from '../route/plan.ts';
import { NearLines } from '../run/near.ts';
import { type Coord, decodePolyline, haversineM } from '../walks/types.ts';
import { type DestKind, type Pt, type Way, signedAlong, waysAlong } from './area.ts';
import { type Hike, type Leg, parkAt } from './hikes.ts';
import { type Terrain, loadTerrain } from './terrain.ts';

export interface Plan { /** Local date and time, as in 2027-01-02T08:00. */ when: string; note: string }
export interface Shared { hike: Hike; plan: Plan }

function encodePolyline(line: Pt[]): string {
  let out = '', px = 0, py = 0;
  const put = (v: number) => { let n = v < 0 ? ~(v << 1) : v << 1; while (n >= 32) { out += String.fromCharCode((32 | (n & 31)) + 63); n >>= 5; } out += String.fromCharCode(n + 63); };
  for (const [lon, lat] of line) { const x = Math.round(lon * 1e5), y = Math.round(lat * 1e5); put(y - py); put(x - px); px = x; py = y; }
  return out;
}

/** Drops points that make less than `tolerance` metres of difference (Douglas–Peucker). */
export function simplify(line: Pt[], tolerance: number): Pt[] {
  if (line.length < 3) return line;
  const keep = new Uint8Array(line.length), stack: [number, number][] = [[0, line.length - 1]], k = Math.cos((line[0][1] * Math.PI) / 180) * 111_320;
  keep[0] = keep[line.length - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = (line[b][0] - line[a][0]) * k, dy = (line[b][1] - line[a][1]) * 111_320, len = dx * dx + dy * dy;
    let far = 0, at = -1;
    for (let i = a + 1; i < b; i++) {
      const x = (line[i][0] - line[a][0]) * k, y = (line[i][1] - line[a][1]) * 111_320, t = len ? Math.max(0, Math.min(1, (x * dx + y * dy) / len)) : 0, d = Math.hypot(x - t * dx, y - t * dy);
      if (d > far) { far = d; at = i; }
    }
    if (far > tolerance) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return line.filter((_, i) => keep[i]);
}

const to64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const from64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));
const flat = (c: Coord[]): Pt[] => c.map((p) => [p[0], p[1]]);

export function encodeShare({ hike: h, plan }: Shared): string {
  const out = simplify(flat(h.coords.slice(0, h.turn + 1)), 4), back = h.loop ? simplify(flat(h.coords.slice(h.turn)), 4) : [];
  return to64(JSON.stringify([1, h.key, h.name, h.kind, h.dest.map((v) => +v.toFixed(5)), h.startName, h.startKind, encodePolyline(out), back.length ? encodePolyline(back) : '', plan.when, plan.note]));
}

const KINDS = new Set<string>(['peak', 'waterfall', 'cave', 'viewpoint', 'hut', 'lake', 'ruins', 'temple', 'arch', 'sight', 'village']);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** null for anything that isn't a complete, sensible hike: links can be damaged or made up. */
export function decodeShare(code: string): Shared | null {
  try {
    const a = JSON.parse(from64(code)) as unknown[];
    if (!Array.isArray(a) || a[0] !== 1) return null;
    const line = (v: unknown): Pt[] => decodePolyline(text(v, 20_000)).map((p) => [p[0], p[1]]);
    const out = line(a[7]), back = line(a[8]);
    const all = back.length > 1 ? [...out, ...back.slice(1)] : [...out, ...out.slice(0, -1).reverse()];
    const metres = all.reduce((s, p, i) => s + (i ? haversineM(all[i - 1], p) : 0), 0);
    if (out.length < 2 || metres > 100_000 || all.some(([x, y]) => !(Math.abs(x) <= 180 && Math.abs(y) <= 85))) return null;
    const dest = a[4] as Pt;
    if (!Array.isArray(dest) || !dest.every(Number.isFinite) || haversineM(dest, out[out.length - 1]) > 5000) return null;
    const kind = (KINDS.has(String(a[3])) ? a[3] : 'viewpoint') as DestKind, startKind = (['parking', 'transit', 'village'].includes(String(a[6])) ? a[6] : 'road') as Hike['startKind'];
    return {
      hike: { key: text(a[1], 60), name: text(a[2], 120) || 'Hike', local: '', kind, dest: [dest[0], dest[1]], start: out[0], startName: text(a[5], 120), startKind, coords: all, turn: out.length - 1, loop: back.length > 1,
        metres: Math.round(metres), up: 0, down: 0, minutes: 0, legs: [], park: null, famous: false },
      plan: { when: /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(text(a[9], 16)) ? text(a[9], 16) : '', note: text(a[10], 300) },
    };
  } catch { return null; }
}

/** Works out which mapped way each part of a line is on. */
export function matchLegs(coords: Coord[], all: Way[], isSigned: (p: Pt) => boolean): Leg[] {
  // Where two run side by side, assume the open path, not the closed one or the road.
  const ways = [...all].sort((a, b) => Number(a.closed) - Number(b.closed) || Number(b.trail) - Number(a.trail));
  const grids = ways.map((w) => { const n = new NearLines(); n.add(w.coords); return n; }), legs: Leg[] = [];
  let last = -1;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i], at = (f: number): Pt => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], mid = at(0.5), metres = haversineM(a, b);
    const on = (w: number) => grids[w].find(mid, 12) !== null && grids[w].find(at(0.15), 14) !== null && grids[w].find(at(0.85), 14) !== null;
    // Stay on the same way while possible, so crossings don't cause a jump.
    if (last < 0 || ways[last].closed || !on(last)) last = ways.findIndex((_, w) => on(w));
    const w = ways[last] as Way | undefined, signed = isSigned(mid), prev = legs.at(-1), wayId = w?.id ?? 0;
    if (prev?.wayId === wayId && prev.signed === signed) { prev.to = i; prev.metres += metres; continue; }
    legs.push({ wayId, name: w?.name ?? '', from: i - 1, to: i, metres, trail: w?.trail ?? true, track: w?.track ?? false, busy: w?.busy ?? false, sac: w?.sac ?? '', signed, visibility: w?.visibility ?? '', notes: w ? [...w.notes, ...(w.closed ? ['closed'] : [])] : ['unmapped'] });
  }
  return legs;
}

/** Looks a hike from a link up in today's map, as if we had just found it ourselves. */
export async function recheck(h: Hike, terrain?: Terrain): Promise<Hike> {
  const line = flat(h.coords.slice(0, h.loop ? undefined : h.turn + 1)), xs = line.map((p) => p[0]), ys = line.map((p) => p[1]);
  const [ways, land, ground] = await Promise.all([waysAlong(line), signedAlong(line).catch(() => ({ signed: [], parks: [] })), terrain ?? loadTerrain([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])]);
  const near = new NearLines();
  for (const s of land.signed) for (const l of s.lines) if (l.length > 1) near.add(l);
  // Heights every 40 m, because a simplified line can jump over a hill.
  const coords: Coord[] = [];
  let turn = 0;
  h.coords.forEach((p, i) => {
    const a = h.coords[i - 1], n = i ? Math.max(1, Math.ceil(haversineM(a, p) / 40)) : 1;
    for (let k = i ? 1 : n; k <= n; k++) { const x = i ? a[0] + ((p[0] - a[0]) * k) / n : p[0], y = i ? a[1] + ((p[1] - a[1]) * k) / n : p[1], z = ground.at(x, y); coords.push(z === null ? [x, y] : [x, y, Math.round(z)]); }
    if (i === h.turn) turn = coords.length - 1;
  });
  const { up, down } = climb(coords), legs = matchLegs(coords, ways, (p) => near.find(p, 25) !== null);
  return { ...h, coords, turn, legs, up, down, minutes: hikingMinutes(h.metres, up, down), park: parkAt(land.parks, h.dest) };
}
