// Storage interfaces for the API, with in-memory and JSON-file implementations for tests and
// local Node development. The Cloudflare Worker uses D1 instead (worker/stores.ts).
// The browser holds only a random session id in an httpOnly cookie; Strava tokens stay here.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { StravaTokens } from './strava.ts';
import type { ContributionRow } from './heatmap.ts';

export interface Session {
  strava?: StravaTokens;
}

export interface SessionStore {
  get(id: string): Promise<Session | undefined>;
  set(id: string, s: Session): Promise<void>;
}

export interface HeatmapStore {
  /** Inserts or replaces the person's contributions (keyed by person + walkKey). */
  put(rows: ContributionRow[]): Promise<void>;
  deletePerson(person: string): Promise<number>;
  countForPerson(person: string): Promise<number>;
  all(): Promise<ContributionRow[]>;
}

export interface Stores {
  sessions: SessionStore;
  heatmap: HeatmapStore;
}

function jsonFile<T>(path: string | null, initial: T) {
  let data: T = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : initial;
  return {
    get: () => data,
    save(next: T) {
      data = next;
      if (!path) return;
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(data), { mode: 0o600 });
    },
  };
}

/** dir = null keeps everything in memory (tests). */
export function localStores(dir: string | null): Stores {
  const sessions = jsonFile<Record<string, Session>>(dir && dir + '/sessions.json', {});
  const contribs = jsonFile<ContributionRow[]>(dir && dir + '/contributions.json', []);
  return {
    sessions: {
      get: async (id) => sessions.get()[id],
      set: async (id, s) => sessions.save({ ...sessions.get(), [id]: s }),
    },
    heatmap: {
      async put(rows) {
        const keys = new Set(rows.map((r) => r.person + '|' + r.walkKey));
        contribs.save([...contribs.get().filter((r) => !keys.has(r.person + '|' + r.walkKey)), ...rows]);
      },
      async deletePerson(person) {
        const before = contribs.get().length;
        contribs.save(contribs.get().filter((r) => r.person !== person));
        return before - contribs.get().length;
      },
      countForPerson: async (person) => contribs.get().filter((r) => r.person === person).length,
      all: async () => contribs.get(),
    },
  };
}
