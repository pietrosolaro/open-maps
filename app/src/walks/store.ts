// Walks are kept in the browser (IndexedDB) for now: nothing leaves the device until the
// heatmap phase adds an explicit opt-in upload.
import type { Walk } from './types.ts';

const DB = 'opentrails', STORE = 'walks';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
  }));
}

export const allWalks = async () => ((await tx('readonly', (s) => s.getAll())) ?? []) as Walk[];

/** Same activity imported twice (e.g. from the Strava archive and the Strava API) keeps the
 * full-resolution copy over a preview. */
export function preferredWalk(existing: Walk | undefined, incoming: Walk): Walk {
  if (existing && !existing.preview && incoming.preview) return existing;
  return incoming;
}

export async function saveWalks(walks: Walk[]): Promise<number> {
  const existing = new Map((await allWalks()).map((w) => [w.id, w]));
  let added = 0;
  await tx('readwrite', (s) => {
    for (const w of walks) {
      const keep = preferredWalk(existing.get(w.id), w);
      if (!existing.has(w.id)) added++;
      if (keep !== existing.get(w.id)) s.put(keep);
    }
  });
  return added;
}

export const deleteAllWalks = () => tx('readwrite', (s) => s.clear());
