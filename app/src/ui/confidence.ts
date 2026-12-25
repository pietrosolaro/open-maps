// The confidence block: a score, then the facts behind it.
import { type Confidence, type RouteConfidence, type Sureness } from '../trails/confidence.ts';
import { FAIR, GOOD, POOR } from '../trails/trails.ts';
import { h, km, niceDate } from './dom.ts';
import { guideLink } from './guide.ts';

const COLOUR: Record<Sureness, string> = { High: GOOD, Fair: FAIR, Low: POOR };
const persons = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`;

interface Fact { label: string; value: string; show?: () => void }

function block(score: number, level: Sureness, of: string, facts: Fact[], note?: string) {
  return h('div', { class: 'conf', c: COLOUR[level] },
    h('div', { class: 'confhead' },
      h('b', { class: 'score' }, score, h('small', {}, '/10')),
      h('div', {}, h('b', {}, `${level} confidence`), h('small', {}, of)),
      guideLink('Why?', 'confidence')),
    h('div', { class: 'meter' }, h('div', { style: `width:${score * 10}%` })),
    h('dl', {}, facts.map((f) => h('div', {}, h('dt', {}, f.label), h('dd', {}, f.value, f.show ? [' ', h('button', { class: 'link', onclick: f.show, 'aria-label': `Show on the map: ${f.label}` }, 'Show')] : null)))),
    note ? h('p', { class: 'soft' }, note) : null);
}

export const trailConfidence = (c: Confidence, sac: string) => block(c.score, c.level, `in the T${sac} rating`, [
  { label: 'Mappers behind it', value: String(c.people) },
  { label: 'Last edited', value: niceDate(c.edited) },
  { label: 'Rating changed', value: c.changes === 0 ? 'Never' : c.changes === 1 ? 'Once' : `${c.changes} times` },
]);

export function routeConfidenceBlock(c: RouteConfidence, show: (parts: number[]) => void) {
  if (c.score === null || !c.level) return h('p', { class: 'soft' }, 'OpenStreetMap didn’t send enough edit history to score this route.');
  const gap = c.trail - c.known;
  return block(c.score, c.level, 'in the ratings on this route', [
    c.fewest ? { label: 'Least-checked part', value: persons(c.fewest.people), show: () => show([c.fewest!.part]) } : null,
    c.oldest ? { label: 'Oldest data', value: niceDate(c.oldest.edited), show: () => show([c.oldest!.part]) } : null,
    { label: 'Disagreements', value: c.changed.length ? `${c.changed.length} ${c.changed.length === 1 ? 'part' : 'parts'}` : 'None', show: c.changed.length ? () => show(c.changed) : undefined },
  ].filter((f) => f !== null), gap > 100 ? `Couldn’t check ${km(gap)} of trail.` : undefined);
}
