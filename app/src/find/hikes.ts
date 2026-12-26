// Turns an area into complete hikes: somewhere you can get to, a way to a place worth reaching,
// and a way back, all within the time and difficulty you asked for.
import { NearLines } from '../run/near.ts';
import { climb, hikingMinutes } from '../route/plan.ts';
import { type Coord, haversineM } from '../walks/types.ts';
import type { Access, Area, Dest, Park, Pt } from './area.ts';
import { type Edge, type Network, buildNetwork, pieces, reachFrom, trace } from './network.ts';
import type { Terrain } from './terrain.ts';

export type Effort = 'easy' | 'medium' | 'hard';
export interface Ask { minutes: number; effort: Effort }

/** What each answer to "how hard?" allows. `steep` is for paths nobody has rated, as climb per metre. */
export const LIMITS: Record<Effort, { sac: number; steep: number; up: number }> = {
  easy: { sac: 1, steep: 0.2, up: 350 },
  medium: { sac: 2, steep: 0.33, up: 900 },
  hard: { sac: 3, steep: 0.5, up: 2000 },
};

export interface Leg {
  wayId: number; name: string; from: number; to: number; metres: number;
  trail: boolean; track: boolean; busy: boolean; sac: string; signed: boolean; visibility: string; notes: string[];
}
export interface Hike {
  key: string; name: string; local: string; kind: Dest['kind'];
  dest: Pt; start: Pt; startName: string; startKind: Access['kind'] | 'road';
  coords: Coord[]; turn: number; loop: boolean;
  metres: number; up: number; down: number; minutes: number;
  legs: Leg[]; park: Park | null; famous: boolean;
}

const inRing = ([x, y]: Pt, r: Pt[]) => {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
  return inside;
};
export const parkAt = (parks: Park[], p: Pt) => parks.find((k) => k.ring.some((poly) => inRing(p, poly[0]) && !poly.slice(1).some((hole) => inRing(p, hole)))) ?? null;

export const steepness = (e: Edge) => (e.up + e.back) / Math.max(e.metres, 1);

/** Lays edges end to end as one line, with heights, and notes what each stretch is. */
export function layOut(net: Network, path: { edge: number; fromA: boolean }[], terrain: Terrain): { coords: Coord[]; legs: Leg[] } {
  const coords: Coord[] = [], legs: Leg[] = [];
  for (const { edge, fromA } of path) {
    const e = net.edges[edge], w = net.ways[e.way], pts = w.coords.slice(e.from, e.to + 1);
    if (!fromA) pts.reverse();
    const from = Math.max(coords.length - 1, 0);
    pts.forEach((p, i) => { if (i || !coords.length) { const z = terrain.at(p[0], p[1]); coords.push(z === null ? [p[0], p[1]] : [p[0], p[1], Math.round(z)]); } });
    const last = legs.at(-1), to = coords.length - 1;
    if (last?.wayId === w.id && last.signed === e.signed) { last.to = to; last.metres += e.metres; }
    else legs.push({ wayId: w.id, name: w.name, from, to, metres: e.metres, trail: w.trail, track: w.track, busy: w.busy, sac: w.sac, signed: e.signed, visibility: w.visibility, notes: w.notes });
  }
  return { coords, legs };
}

const total = (legs: Leg[], pick: (l: Leg) => boolean) => legs.reduce((s, l) => s + (pick(l) ? l.metres : 0), 0);
export const trailMetres = (legs: Leg[]) => total(legs, (l) => l.trail);
export const share = (legs: Leg[], pick: (l: Leg) => boolean) => { const t = trailMetres(legs); return t ? total(legs, (l) => l.trail && pick(l)) / t : 0; };

const KIND_WORTH: Record<Dest['kind'], number> = { peak: 1, waterfall: 1.1, cave: 0.8, viewpoint: 0.8, hut: 0.9, lake: 1, ruins: 0.7, temple: 0.6, arch: 0.8, sight: 0.6, village: 0.5 };
const pause = () => new Promise<void>((r) => setTimeout(r));

export function network(area: Area, terrain: Terrain): Network {
  const signed = new NearLines();
  for (const s of area.signed) for (const l of s.lines) if (l.length > 1) signed.add(l);
  return buildNetwork(area.ways, terrain, (p) => signed.find(p, 25) !== null);
}

/** Where a hike can begin: places on the network near parking, public transport or a village. */
function starts(net: Network, access: Access[]): Map<number, Access | null> {
  const cell = (p: Pt) => `${Math.floor(p[0] / 0.004)},${Math.floor(p[1] / 0.004)}`, grid = new Map<string, number[]>();
  net.at.forEach((p, i) => { if (net.out[i].length) { const k = cell(p); (grid.get(k) ?? grid.set(k, []).get(k)!).push(i); } });
  const out = new Map<number, Access | null>(), near = { parking: 120, transit: 200, village: 350 };
  const order = { parking: 0, transit: 1, village: 2 };
  for (const a of [...access].sort((x, y) => order[x.kind] - order[y.kind])) {
    let best = -1, bd = near[a.kind];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
      for (const i of grid.get(cell([a.at[0] + dx * 0.004, a.at[1] + dy * 0.004])) ?? []) { const d = haversineM(a.at, net.at[i]); if (d < bd) { bd = d; best = i; } }
    if (best >= 0 && !out.get(best)) out.set(best, a);
  }
  // Anywhere a road meets a path will do, though it's a weaker place to begin.
  net.road.forEach((r, i) => { if (r && !out.has(i) && net.out[i].some((e) => net.ways[net.edges[e].way].trail)) out.set(i, null); });
  return out;
}

export async function buildHikes(area: Area, net: Network, terrain: Terrain, ask: Ask, centre: Pt, relaxed = false): Promise<Hike[]> {
  const lim = LIMITS[ask.effort], begin = starts(net, area.access), found: { hike: Hike; score: number; worth: number }[] = [];
  const base = (e: Edge) => {
    const w = net.ways[e.way];
    if (!w.trail) return w.busy ? 3 : 1.7;
    if (w.sac ? Number(w.sac) > lim.sac : !w.steps && e.metres > 80 && steepness(e) > lim.steep) return Infinity;
    if (ask.effort === 'easy' && /^(bad|horrible|no)$/.test(w.visibility)) return Infinity;
    return (e.signed ? 0.75 : 1) * (w.sac ? 0.9 : 1) * (w.track ? 1.15 : 1);
  };
  const grid = new Map<string, number[]>(), cell = (x: number, y: number) => `${Math.floor(x / 0.004)},${Math.floor(y / 0.004)}`;
  net.at.forEach((p, i) => { if (net.out[i].length) { const k = cell(p[0], p[1]); (grid.get(k) ?? grid.set(k, []).get(k)!).push(i); } });
  const nearDest = (d: Dest) => {
    const span = Math.ceil(d.reach / 350), hits: [number, number][] = [];
    for (let dx = -span; dx <= span; dx++) for (let dy = -span; dy <= span; dy++)
      for (const i of grid.get(cell(d.at[0] + dx * 0.004, d.at[1] + dy * 0.004)) ?? []) { const m = haversineM(d.at, net.at[i]); if (m <= d.reach) hits.push([m, i]); }
    return hits.sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  };
  // Unknown "attractions" are often a statue or a paid ride, so they come last.
  const worth = (d: Dest) => (d.kind === 'sight' && !d.famous ? 0.25 : KIND_WORTH[d.kind]) * (1 + (d.famous ? 0.4 : 0) + 0.45 * Math.log2(1 + Math.min(d.languages, 40))) / (1 + haversineM(d.at, centre) / 9000);
  // Where few peaks or waterfalls are mapped, walking from village to village is often the hike.
  const villages: Dest[] = relaxed ? area.access.filter((a) => a.kind === 'village' && a.name).map((a) => ({ id: 'v' + a.at.join(), kind: 'village', name: a.name, local: '', at: a.at, reach: 250, famous: false, languages: 0 })) : [];
  const dests = [...area.dests, ...villages].sort((a, b) => worth(b) - worth(a)).slice(0, 90);

  // Some goals sit on a scrap of path that isn't joined to anything. Use the nearest path you can walk to.
  const piece = pieces(net), open = new Set([...begin.keys()].map((n) => piece[n]));

  let tick = performance.now();
  for (const d of dests) {
    if (performance.now() - tick > 40) { await pause(); tick = performance.now(); }
    const goals = nearDest(d).filter((n) => open.has(piece[n])).slice(0, 1);
    if (!goals.length) continue;
    const back = reachFrom(net, goals, ask.minutes * 0.62, base);
    // The best place to begin: a real start, and an outing that uses the time well.
    const options: { node: number; score: number }[] = [];
    for (const [node, a] of begin) {
      const m = back.minutes[node];
      if (!(m > ask.minutes * (relaxed ? 0.09 : 0.2) && m < ask.minutes * 0.56)) continue;
      const score = (1 - Math.abs(m / ask.minutes - 0.44) * 1.4) * (a ? 1 : 0.5) / (1 + haversineM(net.at[node], centre) / 12_000) * (m / back.cost[node]);
      options.push({ node, score });
    }
    // The first that works out as a whole hike. The rest are fallbacks.
    for (const best of options.sort((x, y) => y.score - x.score).filter((o, i, all) => i < 8 || (i < 40 && i % 8 === 0) || all.length < 8)) {
    const out = trace(net, back, best.node), used = new Set(out.map((s) => s.edge));
    // Try to come home another way; accept it when it's mostly new ground and fits the time.
    const home = reachFrom(net, [best.node], ask.minutes * 0.7, (e, i) => base(e) * (used.has(i) ? 3 : 1));
    let ret = trace(net, home, goals[0]);
    const goalMin = home.minutes[goals[0]], repeated = ret.reduce((s, x) => s + (used.has(x.edge) ? net.edges[x.edge].metres : 0), 0) / Math.max(1, ret.reduce((s, x) => s + net.edges[x.edge].metres, 0));
    const loop = Number.isFinite(goalMin) && repeated < 0.4 && back.minutes[best.node] + goalMin <= ask.minutes * 1.05;
    if (!loop) ret = [...out].reverse().map((s) => ({ edge: s.edge, fromA: !s.fromA }));
    const go = layOut(net, out, terrain), all = layOut(net, [...out, ...ret], terrain);
    const metres = Math.round(all.legs.reduce((s, l) => s + l.metres, 0)), { up, down } = climb(all.coords), minutes = hikingMinutes(metres, up, down);
    const onTrail = trailMetres(all.legs) / metres;
    // Flat walks between villages are rarely what anyone means by a hike.
    if ((d.kind === 'village' && up < 120) || (d.kind === 'sight' && !d.famous && up < 60) || minutes < 40 || metres < 1500 || onTrail < (relaxed ? 0.35 : 0.6) || total(all.legs, (l) => l.busy) > metres * 0.2 || up > lim.up || minutes > ask.minutes * 1.15 || minutes < ask.minutes * (relaxed ? 0.18 : 0.4)) continue;
    const a = begin.get(best.node) ?? null, s = net.at[best.node];
    const hike: Hike = {
      key: d.id, name: d.name, local: d.local, kind: d.kind, dest: d.at, start: s, startName: a?.name ?? '', startKind: a?.kind ?? 'road',
      coords: all.coords, turn: go.coords.length - 1, loop, metres, up, down, minutes, legs: all.legs, park: parkAt(area.parks, d.at), famous: d.famous,
    };
    found.push({ hike, score: (0.85 + Math.min(up, 500) / 2000) * worth(d) * best.score * onTrail * (loop ? 1.2 : 1) * (0.7 + 0.5 * share(all.legs, (l) => l.signed)) * (0.85 + 0.3 * share(all.legs, (l) => l.sac !== '')), worth: worth(d) });
      break;
    }
  }
  // Different hikes, not five versions of one: skip those that mostly repeat a better one.
  // Between two that share most of their trail, the better-known place wins.
  const keep: { hike: Hike; worth: number }[] = [];
  for (const f of found.sort((a, b) => b.score - a.score)) {
    const { hike } = f;
    if (keep.some((k) => k.hike.name === hike.name)) continue;
    const ids = new Set(hike.legs.map((l) => l.wayId));
    const alike = keep.filter(({ hike: k }) => { const same = k.legs.reduce((s, l) => s + (l.trail && ids.has(l.wayId) ? l.metres : 0), 0); return same >= 0.55 * Math.min(trailMetres(k.legs), trailMetres(hike.legs)); });
    if (!alike.length) { if (keep.length < 9) keep.push(f); }
    else if (alike.length === 1 && f.worth > alike[0].worth * 1.2) keep[keep.indexOf(alike[0])] = f;
  }
  return keep.map((k) => k.hike);
}

/** Tries for a good match first, then settles for shorter outings and village walks. */
export async function findHikes(area: Area, net: Network, terrain: Terrain, ask: Ask, centre: Pt): Promise<Hike[]> {
  const best = await buildHikes(area, net, terrain, ask, centre);
  if (best.length >= 4) return best;
  const more = await buildHikes(area, net, terrain, ask, centre, true);
  return [...best, ...more.filter((m) => best.every((b) => b.key !== m.key))].slice(0, 9);
}
