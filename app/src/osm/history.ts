// The full edit history of one trail, fetched from OpenStreetMap when someone opens it.
import { readCell, writeCells } from './cache.ts';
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

const recent = new Map<number, History>();

/** Always asks OpenStreetMap, so someone's own edit shows up straight away. */
export async function fetchHistory(osmId: number): Promise<History> {
  const res = await fetch(`https://api.openstreetmap.org/api/0.6/way/${osmId}/history.json`);
  if (!res.ok) throw new Error(`OpenStreetMap answered ${res.status}`);
  const history = toHistory(((await res.json()) as { elements: Version[] }).elements);
  recent.set(osmId, history);
  void writeCells(new Map([['history:' + osmId, history]]));
  return history;
}

/** Histories for many trails, up to a week old, a few requests at a time. Failures are left out. */
export async function histories(osmIds: number[], wanted: () => boolean = () => true): Promise<Map<number, History>> {
  const queue = [...new Set(osmIds)], out = new Map<number, History>();
  let failures = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let id = queue.shift(); id !== undefined && wanted() && failures < 5; id = queue.shift()) {
      try {
        const h = recent.get(id) ?? (await readCell<History>('history:' + id)) ?? (await fetchHistory(id));
        recent.set(id, h);
        out.set(id, h);
      } catch { failures++; }
    }
  }));
  return out;
}
