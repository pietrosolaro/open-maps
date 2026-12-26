// Browser side of the Strava connection. All calls go to our own API server.
import type { Coord, Walk } from './types.ts';

export interface StravaStatus { configured: boolean; connected: boolean; athlete: string | null }

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status });
  return body as T;
}

export async function stravaStatus(): Promise<StravaStatus> {
  try {
    return await json<StravaStatus>(await fetch('/api/strava/status'));
  } catch {
    return { configured: false, connected: false, athlete: null };
  }
}

export const connectStrava = () => { location.href = '/auth/strava/start'; };
export const disconnectStrava = () => fetch('/auth/strava/logout', { method: 'POST' });

/** Every walk, hike and run on the account, as previews. One request per 100 activities. */
export async function fetchStravaWalks(onPage?: (n: number) => void): Promise<Walk[]> {
  const all: Walk[] = [];
  for (let page = 1; ; page++) {
    const r = await json<{ walks: Walk[]; done: boolean }>(await fetch(`/api/strava/walks?page=${page}`));
    all.push(...r.walks);
    onPage?.(all.length);
    if (r.done) return all;
  }
}

/** Full-resolution track for one Strava walk ("strava:123" → 123). */
export async function fetchStravaTrack(walkId: string): Promise<Coord[]> {
  const r = await json<{ coords: Coord[] }>(await fetch(`/api/strava/walks/${walkId.replace('strava:', '')}/track`));
  return r.coords;
}
