// Browser side of the heatmap: reading the public map and sharing the user's own walks.
import type { Walk } from '../walks/types.ts';
import { type Contribution, type MatchTrail, shareablePart, toContribution } from './contribution.ts';
import { type CellKey, cellsAlong } from '../osm/cells.ts';

export interface Heatmap { minPeople: number; throughWeek: string | null; trails: Record<string, number> }

const SHARE_KEY = 'opentrails.shareWalks';
export const sharingOn = () => localStorage.getItem(SHARE_KEY) === '1';
export const setSharing = (on: boolean) => localStorage.setItem(SHARE_KEY, on ? '1' : '0');

/** fresh = skip the browser cache, e.g. right after the user shared walks. */
export async function fetchHeatmap(fresh = false): Promise<Heatmap | null> {
  try {
    const res = await fetch('/api/heatmap', fresh ? { cache: 'no-cache' } : {});
    return res.ok ? ((await res.json()) as Heatmap) : null;
  } catch {
    return null;
  }
}

/** Matches walks to trails on this device and uploads only the result. The trails around each
 * walk come from OpenStreetMap, asked for by map square after the walk's ends are cut off. */
export async function shareWalks(
  walks: Walk[], trailsIn: (cells: CellKey[]) => Promise<MatchTrail[]>, onProgress?: (done: number) => void,
): Promise<{ shared: number; noTrail: number; failed: number }> {
  const contributions: Contribution[] = [];
  let failed = 0;
  for (const [i, w] of walks.entries()) {
    const part = shareablePart(w);
    if (part) {
      try {
        const c = toContribution(w, part, await trailsIn(cellsAlong(part)));
        if (c) contributions.push(c);
      } catch { failed++; }
    }
    onProgress?.(i + 1);
  }
  if (contributions.length) {
    const res = await fetch('/api/heatmap/contributions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contributions }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `HTTP ${res.status}`);
  }
  return { shared: contributions.length, noTrail: walks.length - contributions.length - failed, failed };
}

export async function unshareAll(): Promise<number> {
  const res = await fetch('/api/heatmap/contributions', { method: 'DELETE' });
  return res.ok ? (await res.json()).deleted : 0;
}
