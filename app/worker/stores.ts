import type { D1Database } from '@cloudflare/workers-types';
import type { Stores } from '../server/sessions.ts';
import type { ContributionRow } from '../server/heatmap.ts';

export function d1Stores(db: D1Database): Stores {
  return {
    sessions: {
      async get(id) {
        const row = await db.prepare('SELECT data FROM sessions WHERE id = ?').bind(id).first<{ data: string }>();
        return row ? JSON.parse(row.data) : undefined;
      },
      async set(id, s) {
        await db.prepare('INSERT INTO sessions (id, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at')
          .bind(id, JSON.stringify(s), Date.now()).run();
      },
    },
    heatmap: {
      async put(rows) {
        if (!rows.length) return;
        const stmt = db.prepare('INSERT OR REPLACE INTO contributions (person, account_day, kind, source, walk_key, week, trail_ids, cell_x, cell_y, slot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
        await db.batch(rows.map((r) => stmt.bind(r.person, r.accountDay, r.kind, r.source, r.walkKey, r.week, JSON.stringify(r.trailIds), r.startCell[0], r.startCell[1], r.startSlot, Date.now())));
      },
      async deletePerson(person) {
        const r = await db.prepare('DELETE FROM contributions WHERE person = ?').bind(person).run();
        return r.meta.changes ?? 0;
      },
      async all() {
        const { results } = await db.prepare('SELECT person, account_day, kind, source, walk_key, week, trail_ids, cell_x, cell_y, slot FROM contributions')
          .all<{ person: string; account_day: number; kind: ContributionRow['kind']; source: ContributionRow['source']; walk_key: string; week: string; trail_ids: string; cell_x: number; cell_y: number; slot: number }>();
        return results.map((r): ContributionRow => ({
          person: r.person, accountDay: r.account_day, kind: r.kind, source: r.source, walkKey: r.walk_key, week: r.week, trailIds: JSON.parse(r.trail_ids),
          startCell: [r.cell_x, r.cell_y], startSlot: r.slot,
        }));
      },
    },
  };
}
