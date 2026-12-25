// Keeps fetched cells in the browser for a week, so revisiting an area is instant and the free
// community servers aren't asked twice. Failures here only cost speed, so they're swallowed.

const MAX_AGE = 7 * 24 * 3600 * 1000;
let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('opentrails-osm', 2);
    req.onupgradeneeded = () => {
      // Version 2 added forest tracks, so older cells are incomplete.
      if (req.result.objectStoreNames.contains('cells')) req.result.deleteObjectStore('cells');
      req.result.createObjectStore('cells').createIndex('at', 'at');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

export async function readCell<T>(key: string): Promise<T | null> {
  try {
    const store = (await db()).transaction('cells').objectStore('cells');
    return await new Promise((resolve) => {
      const r = store.get(key);
      r.onsuccess = () => resolve(r.result && Date.now() - r.result.at < MAX_AGE ? r.result.data : null);
      r.onerror = () => resolve(null);
    });
  } catch { return null; }
}

export async function writeCells(cells: Map<string, unknown>): Promise<void> {
  try {
    const store = (await db()).transaction('cells', 'readwrite').objectStore('cells');
    for (const [k, data] of cells) store.put({ at: Date.now(), data }, k);
    store.index('at').openCursor(IDBKeyRange.upperBound(Date.now() - MAX_AGE)).onsuccess = (e) => {
      const cur = (e.target as IDBRequest<IDBCursorWithValue | null>).result;
      if (cur) { cur.delete(); cur.continue(); }
    };
  } catch { /* cache only */ }
}
