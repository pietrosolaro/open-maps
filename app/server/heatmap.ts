// Builds the public heatmap from anonymous contributions, counting independent people per trail.
// See docs/plan.md, "Heatmap: privacy and anti-manipulation". This is the 80/20 version:
// - one person = one OpenStreetMap account (hashed; the raw account id is never stored here)
// - an account counts only once it is `minAccountDays` old, so a batch of new ones moves nothing
// - only files people upload count, never data from Strava's API (its agreement forbids pooling)
// - walkers and runners are counted separately
// - each person counts once per trail, however often they walk it
// - people who walked together (close start place and time, mostly the same trails) count once
// - people seen walking together twice or more are linked and count once everywhere
// - a trail appears only with at least `minPeople` independent people
// - the current week is held back, so the map never shows who is out right now
// Not yet: plausibility checks (the server never sees the track, so these belong in the browser
// or in a future app that can vouch for itself).

export interface ContributionRow {
  person: string;
  /** When the person's account was created, in days since the Unix epoch. */
  accountDay: number;
  kind: 'walk' | 'run';
  source: 'file' | 'strava_archive' | 'apple_health';
  walkKey: string;
  week: string;
  trailIds: string[];
  startCell: [number, number];
  startSlot: number;
}

export interface Heatmap {
  minPeople: number;
  /** Walks up to and including this ISO week are counted. */
  throughWeek: string | null;
  /** trail id → number of independent people, only for trails at or above minPeople */
  trails: Record<string, number>;
  /** The same for runners. */
  runs: Record<string, number>;
}

const CO_WALK_JACCARD = 0.7;
const LINK_AFTER_CO_WALKS = 2;

function jaccard(a: string[], b: string[]): number {
  const sa = new Set(a);
  let inter = 0;
  for (const x of new Set(b)) if (sa.has(x)) inter++;
  return inter / (sa.size + new Set(b).size - inter);
}

export function walkedTogether(a: ContributionRow, b: ContributionRow): boolean {
  return a.person !== b.person
    && Math.abs(a.startSlot - b.startSlot) <= 1
    && Math.abs(a.startCell[0] - b.startCell[0]) <= 1
    && Math.abs(a.startCell[1] - b.startCell[1]) <= 1
    && jaccard(a.trailIds, b.trailIds) >= CO_WALK_JACCARD;
}

class UnionFind {
  private parent = new Map<string, string>();
  find(x: string): string {
    let p = this.parent.get(x) ?? x;
    if (p !== x) { p = this.find(p); this.parent.set(x, p); }
    return p;
  }
  union(a: string, b: string) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

export function computeHeatmap(rows: ContributionRow[], opts: { minPeople: number; currentWeek: string; newestAccountDay?: number }): Heatmap {
  const done = rows.filter((r) => r.week < opts.currentWeek && r.accountDay <= (opts.newestAccountDay ?? Infinity));
  const sorted = [...done].sort((a, b) => a.startSlot - b.startSlot);

  // Pairs of walks by different people that look like one group outing.
  const pairs: [ContributionRow, ContributionRow][] = [];
  for (let i = 0; i < sorted.length; i++)
    for (let j = i + 1; j < sorted.length && sorted[j].startSlot - sorted[i].startSlot <= 1; j++)
      if (walkedTogether(sorted[i], sorted[j])) pairs.push([sorted[i], sorted[j]]);

  // People who keep walking together are treated as one person everywhere.
  const coWalks = new Map<string, number>();
  const linked = new UnionFind();
  for (const [a, b] of pairs) {
    const key = [a.person, b.person].sort().join('|');
    const n = (coWalks.get(key) ?? 0) + 1;
    coWalks.set(key, n);
    if (n >= LINK_AFTER_CO_WALKS) linked.union(a.person, b.person);
  }

  const count = (kind: ContributionRow['kind']) => {
    const people = new Map<string, Set<string>>();
    for (const r of done) if (r.kind === kind) for (const t of new Set(r.trailIds)) (people.get(t) ?? people.set(t, new Set()).get(t)!).add(r.person);

    const trails: Record<string, number> = {};
    for (const [trail, persons] of people) {
      const uf = new UnionFind();
      for (const [a, b] of pairs)
        if (a.trailIds.includes(trail) && b.trailIds.includes(trail)) uf.union(linked.find(a.person), linked.find(b.person));
      const groups = new Set([...persons].map((p) => uf.find(linked.find(p))));
      if (groups.size >= opts.minPeople) trails[trail] = groups.size;
    }
    return trails;
  };
  const weeks = done.map((r) => r.week).sort();
  return { minPeople: opts.minPeople, throughWeek: weeks.at(-1) ?? null, trails: count('walk'), runs: count('run') };
}

export const WEEK_RE = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;
const SOURCES = ['file', 'strava_archive', 'apple_health'];
const TRAIL_ID_RE = /^[\w:-]{1,40}$/;

/** Checks an uploaded contribution's shape; returns null when it isn't acceptable. */
export function validContribution(x: unknown): Omit<ContributionRow, 'person' | 'accountDay'> | null {
  const c = x as Record<string, unknown>;
  if (!c || typeof c !== 'object') return null;
  const { kind, source, walkKey, week, trailIds, startCell, startSlot } = c;
  if (kind !== 'walk' && kind !== 'run') return null;
  if (typeof source !== 'string' || !SOURCES.includes(source)) return null;
  if (typeof walkKey !== 'string' || walkKey.length < 1 || walkKey.length > 200) return null;
  if (typeof week !== 'string' || !WEEK_RE.test(week)) return null;
  if (!Array.isArray(trailIds) || trailIds.length < 1 || trailIds.length > 500 || !trailIds.every((t) => typeof t === 'string' && TRAIL_ID_RE.test(t))) return null;
  if (!Array.isArray(startCell) || startCell.length !== 2 || !startCell.every(Number.isInteger)) return null;
  if (!Number.isInteger(startSlot)) return null;
  return { kind, source: source as ContributionRow['source'], walkKey, week, trailIds: [...new Set(trailIds as string[])], startCell: startCell as [number, number], startSlot: startSlot as number };
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
