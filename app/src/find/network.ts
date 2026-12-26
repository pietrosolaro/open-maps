// The paths and small roads of an area as a network you can search: junctions joined by stretches.
import { haversineM } from '../walks/types.ts';
import type { Pt, Way } from './area.ts';
import type { Terrain } from './terrain.ts';

export interface Edge {
  a: number; b: number; way: number; from: number; to: number; metres: number;
  /** Climb walking from a to b, and from b to a. */
  up: number; back: number;
  signed: boolean;
}
export interface Network { ways: Way[]; at: Pt[]; ele: number[]; edges: Edge[]; out: number[][]; /** Junctions you can drive to. */ road: boolean[] }

const key = (p: Pt) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;

export function buildNetwork(ways: Way[], terrain: Terrain, isSigned: (p: Pt) => boolean = () => false): Network {
  const uses = new Map<string, number>();
  for (const w of ways) w.coords.forEach((p, i) => { const k = key(p); uses.set(k, (uses.get(k) ?? 0) + (i === 0 || i === w.coords.length - 1 ? 2 : 1)); });
  const ids = new Map<string, number>(), net: Network = { ways, at: [], ele: [], edges: [], out: [], road: [] };
  const node = (p: Pt) => {
    const k = key(p);
    let id = ids.get(k);
    if (id === undefined) { id = net.at.length; ids.set(k, id); net.at.push(p); net.ele.push(terrain.at(p[0], p[1]) ?? 0); net.out.push([]); net.road.push(false); }
    return id;
  };
  ways.forEach((w, wi) => {
    let from = 0, metres = 0, up = 0, back = 0;
    // Heights are compared every 40 m or so; closer than that is noise in the terrain data.
    let ref = terrain.at(w.coords[0][0], w.coords[0][1]) ?? 0, since = 0;
    const step = (p: Pt) => { const e = terrain.at(p[0], p[1]) ?? ref; if (e > ref) up += e - ref; else back += ref - e; ref = e; since = 0; };
    for (let i = 1; i < w.coords.length; i++) {
      const d = haversineM(w.coords[i - 1], w.coords[i]);
      metres += d; since += d;
      const last = i === w.coords.length - 1, junction = last || uses.get(key(w.coords[i]))! > 1;
      if (since >= 40 || junction) step(w.coords[i]);
      if (!junction) continue;
      const a = node(w.coords[from]), b = node(w.coords[i]);
      if (!w.trail) net.road[a] = net.road[b] = true;
      if (a !== b && !w.closed) {
        const e = net.edges.length;
        net.edges.push({ a, b, way: wi, from, to: i, metres, up, back, signed: isSigned(w.coords[(from + i) >> 1]) });
        net.out[a].push(e);
        net.out[b].push(e);
      }
      from = i; metres = up = back = 0;
    }
  });
  return net;
}

/** Walking minutes along an edge, one way. Simpler than the signpost rule, but it adds up. */
export const minutesOn = (e: Edge, fromA: boolean) => e.metres / 67 + (fromA ? e.up : e.back) / 9;

/** Which joined-up piece of the network each junction belongs to. */
export function pieces(net: Network): Int32Array {
  const piece = new Int32Array(net.at.length).fill(-1);
  for (let s = 0; s < piece.length; s++) {
    if (piece[s] >= 0) continue;
    const todo = [s];
    piece[s] = s;
    while (todo.length) { const u = todo.pop()!; for (const i of net.out[u]) { const e = net.edges[i], v = e.a === u ? e.b : e.a; if (piece[v] < 0) { piece[v] = s; todo.push(v); } } }
  }
  return piece;
}

export interface Reach { minutes: Float64Array; cost: Float64Array; via: Int32Array }

/** Shortest ways to `goals` from everywhere within `limit` minutes, walking towards the goal.
 * `weight` makes a stretch more or less attractive; Infinity rules it out. */
export function reachFrom(net: Network, goals: number[], limit: number, weight: (e: Edge, i: number) => number, towards = true): Reach {
  const n = net.at.length, minutes = new Float64Array(n).fill(Infinity), cost = new Float64Array(n).fill(Infinity), via = new Int32Array(n).fill(-1);
  const heap: [number, number][] = [];
  const push = (c: number, v: number) => {
    let i = heap.push([c, v]) - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let i = 0; ;) { const l = 2 * i + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (l + 1 < heap.length && heap[l + 1][0] < heap[m][0]) m = l + 1; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; }
    }
    return top;
  };
  for (const g of goals) { minutes[g] = cost[g] = 0; push(0, g); }
  while (heap.length) {
    const [c, u] = pop();
    if (c > cost[u]) continue;
    for (const ei of net.out[u]) {
      const e = net.edges[ei], w = weight(e, ei);
      if (w === Infinity) continue;
      const v = e.a === u ? e.b : e.a;
      // Walking towards the goal means going v → u.
      const m = minutesOn(e, towards ? e.a === v : e.a === u), t = minutes[u] + m, next = c + m * w;
      if (t > limit || next >= cost[v]) continue;
      cost[v] = next; minutes[v] = t; via[v] = ei;
      push(next, v);
    }
  }
  return { minutes, cost, via };
}

/** The edges from `start` to the goal, in walking order. */
export function trace(net: Network, r: Reach, start: number): { edge: number; fromA: boolean }[] {
  const out: { edge: number; fromA: boolean }[] = [];
  for (let v = start; r.via[v] !== -1;) { const e = net.edges[r.via[v]], fromA = e.a === v; out.push({ edge: r.via[v], fromA }); v = fromA ? e.b : e.a; }
  return out;
}
