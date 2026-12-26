// Browser side of the heatmap: reading the public map and sharing the user's own walks.
import { type Walk, isRunSport } from '../walks/types.ts';
import { type Contribution, type MatchTrail, mayShare, shareablePart, toContribution } from './contribution.ts';
import { type CellKey, cellsAlong } from '../osm/cells.ts';
import { osmAuth, signOut } from '../osm/edit.ts';

export interface Heatmap { minPeople: number; throughWeek: string | null; trails: Record<string, number>; runs: Record<string, number> }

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

export interface Shared { shared: number; noTrail: number; failed: number; fromStrava: number; countsFrom: string | null }

async function send(init: RequestInit): Promise<Record<string, unknown>> {
  const res = await fetch('/api/heatmap/contributions', { ...init, headers: { 'content-type': 'application/json', authorization: osmAuth() } });
  if (res.status === 401) { signOut(); throw new Error('please sign in with OpenStreetMap again'); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

/** Matches walks to trails on this device and uploads only the result. The trails around each
 * walk come from OpenStreetMap, asked for by map square after the walk's ends are cut off. */
export async function shareWalks(
  walks: Walk[], trailsIn: (cells: CellKey[], run: boolean) => Promise<MatchTrail[]>, onProgress?: (done: number) => void,
): Promise<Shared> {
  const mine = walks.filter(mayShare);
  const contributions: Contribution[] = [];
  let failed = 0;
  for (const [i, w] of mine.entries()) {
    const part = shareablePart(w);
    if (part) {
      try {
        const c = toContribution(w, part, await trailsIn(cellsAlong(part), isRunSport(w.sport)));
        if (c) contributions.push(c);
      } catch { failed++; }
    }
    onProgress?.(i + 1);
  }
  let countsFrom: string | null = null;
  for (let i = 0; i < contributions.length; i += 500) countsFrom = (await send({ method: 'POST', body: JSON.stringify({ contributions: contributions.slice(i, i + 500) }) })).countsFrom as string | null;
  return { shared: contributions.length, noTrail: mine.length - contributions.length - failed, failed, fromStrava: walks.filter((w) => w.source === 'strava_api').length, countsFrom };
}

export const unshareAll = async (): Promise<number> => (await send({ method: 'DELETE' })).deleted as number;
