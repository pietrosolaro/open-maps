// The full edit history of one trail, fetched from OpenStreetMap when someone opens it.
import { type History, sacLevel } from '../trails/trails.ts';

/** Edit facts for many trails at once: how many edits, when the last one was, and by whom. */
export interface Edit { version: number; edited: string; editor: string }

export async function fetchEdits(osmIds: number[]): Promise<Map<number, Edit>> {
  const res = await fetch(`https://api.openstreetmap.org/api/0.6/ways.json?ways=${osmIds.join(',')}`);
  if (!res.ok) throw new Error(`OpenStreetMap answered ${res.status}`);
  const { elements } = (await res.json()) as { elements: { id: number; version: number; timestamp: string; user?: string }[] };
  return new Map(elements.map((e) => [e.id, { version: e.version, edited: e.timestamp.slice(0, 10), editor: e.user ?? '' }]));
}

interface Version { version: number; timestamp: string; user?: string; tags?: Record<string, string> }

export function toHistory(versions: Version[]): History {
  let prev = '';
  const entries = versions.map((v) => {
    const sac = sacLevel(v.tags?.sac_scale);
    const change = sac === prev ? 'other' : prev === '' ? 'rated' : sac === '' ? 'unrated' : 'rerated';
    prev = sac;
    return { date: v.timestamp.slice(0, 10), user: v.user ?? 'unknown', sac, change } as const;
  });
  const since = entries.map((e) => e.change !== 'other').lastIndexOf(true);
  return { entries, agree: since < 0 ? 0 : new Set(entries.slice(since).map((e) => e.user)).size, people: new Set(entries.map((e) => e.user)).size, rerated: entries.filter((e) => e.change === 'rerated').length };
}

export async function fetchHistory(osmId: number): Promise<History> {
  const res = await fetch(`https://api.openstreetmap.org/api/0.6/way/${osmId}/history.json`);
  if (!res.ok) throw new Error(`OpenStreetMap answered ${res.status}`);
  return toHistory(((await res.json()) as { elements: Version[] }).elements);
}
