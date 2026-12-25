// The trails and places loaded so far, filled cell by cell as the user moves around.
import type { CellKey } from './cells.ts';
import type { Place, Trail } from '../trails/trails.ts';
import { type CellData, fetchCells } from './fetch.ts';
import { type Edit, fetchEdits } from './history.ts';
import { readCell, writeCells } from './cache.ts';

const MAX_CELLS = 48; // in memory; older ones are dropped (and stay in the browser cache)
const PER_REQUEST = 6;

export interface TrailStoreDeps {
  read: (k: CellKey) => Promise<CellData | null>;
  write: (m: Map<CellKey, CellData>) => Promise<void>;
  fetch: (k: CellKey[]) => Promise<Map<CellKey, CellData>>;
  edits: (osmIds: number[]) => Promise<Map<number, Edit>>;
}

export class TrailStore {
  private cells = new Map<CellKey, CellData>();
  private queue: Promise<unknown> = Promise.resolve();
  private deps: TrailStoreDeps;
  constructor(deps: TrailStoreDeps = { read: readCell, write: writeCells, fetch: fetchCells, edits: fetchEdits }) { this.deps = deps; }

  has(keys: CellKey[]) { return keys.every((k) => this.cells.has(k)); }

  /** Loads what's missing, one request at a time. `wanted` lets a view the user has already
   * left be skipped; `onProgress` fires as each batch arrives. */
  load(keys: CellKey[], opts: { wanted?: () => boolean; onProgress?: () => void } = {}): Promise<void> {
    const run = async () => {
      const missing: CellKey[] = [];
      for (const k of new Set(keys)) {
        const known = this.cells.get(k);
        if (known) { this.keep(k, known); continue; }
        const cached = await this.deps.read(k);
        if (cached) this.keep(k, cached); else missing.push(k);
      }
      if (missing.length < keys.length) opts.onProgress?.();
      for (let i = 0; i < missing.length; i += PER_REQUEST) {
        if (opts.wanted && !opts.wanted()) return;
        const got = await this.deps.fetch(missing.slice(i, i + PER_REQUEST));
        for (const [k, d] of got) this.keep(k, d);
        void this.deps.write(got);
        opts.onProgress?.();
      }
    };
    const p = this.queue.then(run);
    this.queue = p.catch(() => {});
    return p;
  }

  /** Fills in when and how often trails were edited. Only needed for some views, so it isn't
   * part of loading an area. */
  async loadEdits(keys: CellKey[], onProgress?: () => void): Promise<void> {
    const missing = this.trails(keys).filter((t) => t.version === null);
    for (let i = 0; i < missing.length; i += 200) {
      const got = await this.deps.edits(missing.slice(i, i + 200).map((t) => t.osmId));
      for (const d of this.cells.values()) for (const t of d.trails) {
        const e = got.get(t.osmId);
        if (e) Object.assign(t, e);
      }
      onProgress?.();
    }
    if (missing.length) void this.deps.write(new Map(keys.flatMap((k) => { const d = this.cells.get(k); return d ? [[k, d] as const] : []; })));
  }

  private keep(k: CellKey, d: CellData) {
    this.cells.delete(k); // re-insert so the most recently used is last
    this.cells.set(k, d);
    while (this.cells.size > MAX_CELLS) this.cells.delete(this.cells.keys().next().value!);
  }

  trails(keys?: CellKey[]): Trail[] { return this.collect(keys, (d) => d.trails); }
  places(keys?: CellKey[]): Place[] { return this.collect(keys, (d) => d.places); }
  trail(id: string): Trail | undefined {
    for (const d of this.cells.values()) for (const t of d.trails) if (t.id === id) return t;
  }

  private collect<T extends { id: string }>(keys: CellKey[] | undefined, pick: (d: CellData) => T[]): T[] {
    const out = new Map<string, T>();
    for (const k of keys ?? this.cells.keys()) for (const x of this.cells.get(k) ? pick(this.cells.get(k)!) : []) out.set(x.id, x);
    return [...out.values()];
  }
}
