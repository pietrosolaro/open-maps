// "Was it like we said?" Answers can stay in this browser, or be published for the next hikers
// on Mangrove, the open review service, where any app can read them.
import { type Review, type Subject, reviewsOf, sendReview } from '../open/reviews.ts';
import type { Hike } from './hikes.ts';

export type Outcome = 'yes' | 'different' | 'turned';
export const OUTCOMES: Record<Outcome, string> = { yes: 'As described', different: 'Not as described', turned: 'Turned back' };
export const DIFFERENCES = ['Path blocked or gone', 'Hard to follow', 'Harder than expected', 'Took much longer', 'Closed or not allowed', 'High water', 'Snow or ice', 'Dogs or other animals'];
export interface Answer { outcome: Outcome; what: string[]; note: string; date: string; published: boolean }
export interface Report { outcome: Outcome; date: string; text: string; mine: boolean }

/** What the report is about: the place the hike goes to, found again by its OSM id or its position. */
export function subjectOf(h: Hike): Subject {
  const type = { n: 'node', w: 'way', r: 'relation' }[h.key[0]];
  return { osm: type && /^\w\d+$/.test(h.key) ? `${type}/${h.key.slice(1)}` : `place/${h.dest.map((v) => v.toFixed(4)).join()}`, name: h.name, line: [h.dest] };
}

export const reportText = (a: Answer) => `Hike report, ${a.date}. ${OUTCOMES[a.outcome]}.${a.what.length ? ` ${a.what.join(', ')}.` : ''}${a.note.trim() ? ` ${a.note.trim()}` : ''}`;

export function readReport(r: Pick<Review, 'opinion' | 'mine'>): Report | null {
  const m = r.opinion.match(/^Hike report, (\d{4}-\d\d-\d\d)\. (As described|Not as described|Turned back)\.\s*([\s\S]*)$/);
  if (!m || Number.isNaN(Date.parse(m[1]))) return null;
  return { outcome: (Object.keys(OUTCOMES) as Outcome[]).find((k) => OUTCOMES[k] === m[2])!, date: m[1], text: m[3], mine: r.mine };
}

export const publish = (h: Hike, a: Answer) => sendReview(subjectOf(h), { stars: null, opinion: reportText(a), nickname: '' });

export async function reportsOn(h: Hike): Promise<Report[]> {
  return (await reviewsOf(subjectOf(h))).map(readReport).filter((r) => r !== null).sort((a, b) => b.date.localeCompare(a.date));
}

/** Trouble in the last year. One report is enough to warn; good news never raises the verdict,
 * because we can't tell whether it comes from different people. */
export const problems = (list: Report[], now = new Date()) => list.filter((r) => r.outcome !== 'yes' && now.getTime() - Date.parse(r.date) < 365 * 864e5);
