// How sure can we be of a trail's difficulty rating? A score out of 10 made of three facts that
// are always shown next to it: how many mappers stand behind the rating, how recently anyone
// touched the trail, and whether mappers have disagreed.
import { type History, ageYears } from './trails.ts';

export type Sureness = 'High' | 'Fair' | 'Low';
export interface Confidence {
  score: number;
  level: Sureness;
  /** Mappers who set the current rating, or edited the trail later and left it alone. */
  people: number;
  edited: string;
  changes: number;
}

export const surenessOf = (score: number): Sureness => (score >= 7.5 ? 'High' : score >= 5 ? 'Fair' : 'Low');

/** null when nobody has rated the trail: there is no rating to be sure of. */
export function confidenceIn(h: History, now = new Date()): Confidence | null {
  const last = h.entries.at(-1);
  if (!last?.sac) return null;
  const years = ageYears(last.date, now);
  const people = Math.min(h.agree, 4);
  const fresh = years <= 2 ? 3 : years <= 5 ? 2 : years <= 8 ? 1 : 0;
  // One person can't disagree with themselves, so a lone rating earns nothing here.
  const steady = h.rerated === 0 ? Math.min(3, people <= 1 ? 0 : people) : h.rerated === 1 && people > 1 ? 1 : 0;
  const score = people + fresh + steady;
  return { score, level: surenessOf(score), people: h.agree, edited: last.date, changes: h.rerated };
}

/** A part of a route on one trail. `history` is null when it couldn't be loaded. */
export interface Part { metres: number; rated: boolean; history: History | null }
export interface RouteConfidence {
  /** Average over the trail distance. Unrated trail counts as 0. null when too little is known. */
  score: number | null;
  level: Sureness | null;
  /** Metres of trail that could be looked up, out of all metres of trail. */
  known: number;
  trail: number;
  /** Index of the part with the fewest people, the oldest edit, and the parts that changed. */
  fewest: { part: number; people: number } | null;
  oldest: { part: number; edited: string } | null;
  changed: number[];
}

export function routeConfidence(parts: Part[], now = new Date()): RouteConfidence {
  let sum = 0, known = 0, trail = 0;
  let fewest: RouteConfidence['fewest'] = null, oldest: RouteConfidence['oldest'] = null;
  const changed: number[] = [];
  parts.forEach((p, i) => {
    trail += p.metres;
    if (!p.rated) { known += p.metres; return; }
    const c = p.history && confidenceIn(p.history, now);
    if (!c) return;
    known += p.metres;
    sum += p.metres * c.score;
    if (!fewest || c.people < fewest.people) fewest = { part: i, people: c.people };
    if (!oldest || c.edited < oldest.edited) oldest = { part: i, edited: c.edited };
    if (c.changes) changed.push(i);
  });
  const score = known > 0 && known >= trail * 0.7 ? Math.round((sum / known) * 10) / 10 : null;
  return { score, level: score === null ? null : surenessOf(score), known, trail, fewest, oldest, changed };
}
