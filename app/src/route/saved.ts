// Saved routes stay in this browser.
import type { Point, Route } from './plan.ts';

export interface SavedRoute { id: string; name: string; savedAt: string; points: Point[]; names?: Record<string, string>; maxSac: number; metres: number; up: number; minutes: number }

const KEY = 'opentrails.routes';
export function savedRoutes(): SavedRoute[] {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as SavedRoute[]; } catch { return []; }
}
const store = (l: SavedRoute[]) => localStorage.setItem(KEY, JSON.stringify(l));

export function saveRoute(name: string, points: Point[], names: Record<string, string>, maxSac: number, r: Route) {
  store([{ id: crypto.randomUUID(), name, savedAt: new Date().toISOString(), points, names, maxSac, metres: r.metres, up: r.up, minutes: r.minutes }, ...savedRoutes()]);
}
export const deleteRoute = (id: string) => store(savedRoutes().filter((r) => r.id !== id));
