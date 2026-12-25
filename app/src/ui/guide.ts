// "What do T1 to T6 mean?" and how the confidence score works, in one dialog.
import { SAC } from '../trails/trails.ts';
import { h } from './dom.ts';

const LEVELS: Record<string, { path: string; need: string }> = {
  '1': { path: 'Wide or well-made path, flat or gently sloping. No real risk of falling.', need: 'Trainers are fine. Easy to follow without a map.' },
  '2': { path: 'Clear path all the way, with some steep parts. A fall is possible in places.', need: 'Sure feet, hiking shoes and basic map reading.' },
  '3': { path: 'Usually a visible path, but some parts are exposed. Ropes or chains may help you along, and you may need your hands for balance.', need: 'Very sure feet, good hiking shoes, a head for heights and some mountain experience.' },
  '4': { path: 'Often no path. You use your hands to move forward in places, on steep grass, rock or easy snow. A fall could be serious.', need: 'Sturdy boots, experience of exposed ground, and the judgement to turn back when the weather changes.' },
  '5': { path: 'Mostly no path, with short, easy climbing. Exposed, steep and hard to retreat from.', need: 'Mountain boots, solid alpine experience, and basic skill with an ice axe and rope.' },
  '6': { path: 'No path and usually no markings. Climbing on very exposed, steep rock, sometimes glacier.', need: 'Expert skills. Ropes often can’t protect you here.' },
};

let dialog: HTMLDialogElement | null = null;

export function openGuide(at: 'levels' | 'confidence' = 'levels') {
  dialog ??= document.body.appendChild(build());
  dialog.showModal();
  if (at === 'confidence') dialog.querySelector('#guide-confidence')!.scrollIntoView(); else dialog.scrollTop = 0;
}

export const guideLink = (text: string, at?: 'levels' | 'confidence') => h('button', { class: 'link', type: 'button', onclick: () => openGuide(at) }, text);

function build() {
  const d = h('dialog', { class: 'guide', 'aria-labelledby': 'guide-title', onclick: (e: Event) => { if (e.target === d) d.close(); } },
    h('div', {},
      h('div', { class: 'guidehead' }, h('h1', { id: 'guide-title' }, 'What T1 to T6 mean'), h('button', { class: 'x', 'aria-label': 'Close', onclick: () => d.close() }, '×')),
      h('p', {}, 'T1 to T6 is the Swiss Alpine Club’s hiking scale, used here for trails everywhere. It says how hard the ground is, not how long or tiring the walk is.'),
      h('ul', { class: 'scale' }, Object.entries(LEVELS).map(([k, l]) => h('li', { c: SAC[k].colour },
        h('b', { class: 'tag' }, 'T' + k), h('div', {}, h('b', {}, SAC[k].label), h('p', {}, l.path), h('p', { class: 'soft' }, l.need))))),
      h('div', { class: 'warnbox' }, 'Ratings assume dry ground and good weather. Rain, snow, ice or darkness can make any trail much harder.'),
      h('p', { class: 'note' }, 'Dashed grey trails have no rating. They could be anything from T1 to T6.'),
      h('h2', { id: 'guide-confidence' }, 'How sure we are of a rating'),
      h('p', {}, 'Ratings come from volunteers on OpenStreetMap, and some are better checked than others. The score out of 10 adds up three facts:'),
      h('table', {}, h('tbody', {},
        h('tr', {}, h('td', {}, 'People'), h('td', {}, 'One point for each mapper who set the rating or later edited the trail and left it alone.'), h('td', {}, 'up to 4')),
        h('tr', {}, h('td', {}, 'Age'), h('td', {}, 'Last edited within 2 years: 3. Within 5 years: 2. Within 8 years: 1.'), h('td', {}, 'up to 3')),
        h('tr', {}, h('td', {}, 'Agreement'), h('td', {}, 'Several mappers and no change to the rating. Changed once: 1. Changed more, or only one mapper: 0.'), h('td', {}, 'up to 3')))),
      h('p', { class: 'note' }, 'High is 7.5 or more, Fair is 5 or more. A rating backed by one person never gets above Low.'),
      h('p', { class: 'note' }, 'A route’s score is the average over its trails, and unrated trail counts as 0.'),
      h('div', { class: 'warnbox' }, 'This scores the map data, not the trail. A mapper may have edited a trail without walking it, and a high score doesn’t mean a trail is safe.'),
      h('p', { class: 'note' }, h('a', { class: 'link', href: 'https://wiki.openstreetmap.org/wiki/Key:sac_scale', target: '_blank', rel: 'noopener' }, 'Full scale on the OpenStreetMap wiki'))));
  return d;
}
