// "I walked this": a few questions about a trail, a review of the exact edit, then send.
import { type Change, type OsmWay, type Tags, changesFor, currentWay, editingOn, sendChanges, signIn, signedIn } from '../osm/edit.ts';
import { SAC, type Trail } from '../trails/trails.ts';
import { h } from './dom.ts';

const SAC_TAGS = ['hiking', 'mountain_hiking', 'demanding_mountain_hiking', 'alpine_hiking', 'demanding_alpine_hiking', 'difficult_alpine_hiking'];
const QUESTIONS: { key: string; ask: string; options: [string, string][] }[] = [
  { key: 'sac_scale', ask: 'How hard was the hardest part?', options: SAC_TAGS.map((t, i) => [t, `T${i + 1} ${SAC[i + 1].label}. ${SAC[i + 1].desc}`]) },
  { key: 'trail_visibility', ask: 'How easy was the path to see?', options: [
    ['excellent', 'Clear all the way'], ['good', 'Clear, with a few gaps'], ['intermediate', 'Mostly visible'],
    ['bad', 'Often invisible'], ['horrible', 'Mostly invisible'], ['no', 'No visible path']] },
  { key: 'surface', ask: 'What was it mostly made of?', options: [
    ['ground', 'Earth or natural ground'], ['gravel', 'Gravel'], ['rock', 'Rock'], ['scree', 'Scree'], ['grass', 'Grass'], ['compacted', 'Firm, compacted'], ['paved', 'Paved']] },
];
const LABELS: Record<string, string> = { sac_scale: 'Difficulty', trail_visibility: 'Visibility', surface: 'Surface', check_date: 'Last checked' };

export function checkForm(trail: Trail, done: () => void): HTMLElement {
  const box = h('div', {});
  const show = (...c: (Node | null)[]) => box.replaceChildren(...c.filter((x) => x !== null));
  const fail = (e: unknown) => h('div', { class: 'warnbox', role: 'alert' }, (e as Error).message);

  function invite() {
    show(h('button', { class: 'btn main', onclick: () => void (signedIn() ? ask() : signIn()) }, 'I walked this, update the map'),
      h('p', { class: 'soft note' }, signedIn() ? 'Three quick questions. You approve the edit before it’s sent.' : 'You’ll sign in with your own free OpenStreetMap account.'));
  }

  async function ask() {
    show(h('p', { class: 'soft' }, 'Loading the latest version…'));
    let way: OsmWay;
    try { way = await currentWay(trail.osmId); } catch (e) { return show(fail(e)); }
    const answers: Tags = {};
    show(
      h('p', { class: 'soft' }, 'Only answer what you saw yourself. Skip anything you’re not sure of.'),
      ...QUESTIONS.map((q) => {
        const now = way.tags[q.key];
        const known = q.options.find(([v]) => v === now)?.[1] ?? now?.replaceAll('_', ' ');
        return h('label', { class: 'ask' }, h('b', {}, q.ask),
          h('select', { onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; if (v) answers[q.key] = v; else delete answers[q.key]; } },
            h('option', { value: '' }, now ? `Not sure (map says: ${known})` : 'Not sure'),
            q.options.map(([v, text]) => h('option', { value: v }, text))));
      }),
      h('div', { class: 'row', style: 'margin-top:14px' }, h('button', { class: 'btn main', onclick: () => {
        if (!Object.keys(answers).length) return show(fail(new Error('Answer at least one question, even if the map is already right.')), h('button', { class: 'btn small', style: 'margin-top:10px', onclick: () => void ask() }, 'Back'));
        review(way, changesFor(way, answers, new Date().toLocaleDateString('sv')));
      } }, 'Review'), h('button', { class: 'btn', onclick: invite }, 'Cancel')));
  }

  function review(way: OsmWay, changes: Change[]) {
    const harder = changes.find((c) => c.key === 'sac_scale' && c.from && SAC_TAGS.indexOf(c.to) < SAC_TAGS.indexOf(c.from));
    const send = h('button', { class: 'btn main', onclick: async () => {
      send.disabled = true;
      send.textContent = 'Sending…';
      try {
        await sendChanges(way, changes);
        show(h('p', { role: 'status' }, h('b', {}, 'Sent. Thank you!'), ' It can take a few hours to appear here.'));
        done();
      } catch (e) { show(fail(e), h('button', { class: 'btn small', style: 'margin-top:10px', onclick: () => void ask() }, 'Back')); }
    } }, 'Send to OpenStreetMap');
    show(
      h('p', {}, 'This public edit will be made under your OpenStreetMap name:'),
      h('table', {}, h('tbody', {}, changes.map((c) => h('tr', {}, h('td', {}, LABELS[c.key] ?? c.key), h('td', {}, `${(c.from || 'nothing').replaceAll('_', ' ')} → ${c.to.replaceAll('_', ' ')}`))))),
      harder ? h('div', { class: 'warnbox' }, 'You’re rating this trail easier than before. People may rely on that, so only send it if you walked the whole section.') : null,
      h('div', { class: 'row', style: 'margin-top:14px' }, send, h('button', { class: 'btn', onclick: () => void ask() }, 'Back')));
  }

  if (editingOn()) invite();
  return box;
}
