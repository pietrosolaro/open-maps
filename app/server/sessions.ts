// Server-side session store: the browser holds only a random session id in an httpOnly
// cookie; Strava tokens never reach it. Persisted to a JSON file so restarts during
// development don't log everyone out. Swap for a database before real users.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { StravaTokens } from './strava.ts';

export interface Session {
  strava?: StravaTokens;
}

export interface SessionStore {
  get(id: string): Session | undefined;
  set(id: string, s: Session): void;
  delete(id: string): void;
}

export function memoryStore(): SessionStore {
  const m = new Map<string, Session>();
  return { get: (id) => m.get(id), set: (id, s) => void m.set(id, s), delete: (id) => void m.delete(id) };
}

export function fileStore(path: string): SessionStore {
  const m = new Map<string, Session>(existsSync(path) ? Object.entries(JSON.parse(readFileSync(path, 'utf8'))) : []);
  const save = () => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(Object.fromEntries(m)), { mode: 0o600 });
  };
  return {
    get: (id) => m.get(id),
    set: (id, s) => { m.set(id, s); save(); },
    delete: (id) => { m.delete(id); save(); },
  };
}
