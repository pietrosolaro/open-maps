// Keeps fetched cells in the browser for a week, so revisiting an area is instant and the free
// community servers aren't asked twice. Failures here only cost speed, so they're swallowed.
import type { CellKey } from './cells.ts';
import type { CellData } from './fetch.ts';

const MAX_AGE = 7 * 24 * 3600 * 1000;
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('opentrails-osm', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('cells').createIndex('at', 'at');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export async function readCell(key: CellKey): Promise<CellData | null> {
  try {
    const store = (await db()).transaction('cells').objectStore('cells');
    return await new Promise((resolve) => {
      const r = store.get(key);
      r.onsuccess = () => resolve(r.result && Date.now() - r.result.at < MAX_AGE ? r.result.data : null);
      r.onerror = () => resolve(null);
    });
  } catch { return null; }
}

export async function writeCells(cells: Map<CellKey, CellData>): Promise<void> {
  try {
    const store = (await db()).transaction('cells', 'readwrite').objectStore('cells');
    for (const [k, data] of cells) store.put({ at: Date.now(), data }, k);
    store.index('at').openCursor(IDBKeyRange.upperBound(Date.now() - MAX_AGE)).onsuccess = (e) => {
      const cur = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cur) { cur.delete(); cur.continue(); }
    };
  } catch { /* cache only */ }
}
