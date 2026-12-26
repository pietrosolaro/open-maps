import '@fontsource-variable/source-sans-3';
import { HIKE_LAYERS, createMap, padding, showLayers } from './map.ts';
import './style.css'; // after the map's own styles, so ours win
import { TrailStore } from './osm/store.ts';
import { finishSignIn } from './osm/edit.ts';
import { searchPlaces } from './osm/search.ts';
import { setupExplore } from './ui/explore.ts';
import { setupPlanner } from './ui/planner.ts';
import { RUN_LAYERS, setupRun } from './ui/run.ts';
import { watchForUpdate } from './ui/update.ts';
import { setupWalks } from './ui/walks.ts';
import { $, h } from './ui/dom.ts';

// Coming back from an OpenStreetMap login: finish it before the map reads the address bar.
const osmLogin = await finishSignIn();

let tab = 'explore';
let activity: 'hike' | 'run' = 'hike'; // which paths the map shows; Plan and My walks keep the last one
const sheet = (s: 'peek' | 'half' | 'full') => { document.body.dataset.sheet = s; };

function showTab(next: string) {
  tab = next;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#tabs button')) b.setAttribute('aria-pressed', String(b.dataset.tab === next));
  for (const t of ['explore', 'run', 'plan', 'walks']) $('tab-' + t).hidden = t !== next;
  const nextActivity = next === 'run' ? 'run' : next === 'explore' ? 'hike' : activity;
  if (nextActivity !== activity) {
    activity = nextActivity;
    localStorage.setItem('opentrails.activity', activity);
    showLayers(map, HIKE_LAYERS, activity === 'hike');
    showLayers(map, RUN_LAYERS, activity === 'run');
    void (activity === 'run' ? run.refresh() : explore.refresh());
  }
  if (document.body.dataset.sheet === 'peek') sheet('half');
  $('scroll').scrollTop = 0;
}

for (const b of document.querySelectorAll<HTMLButtonElement>('#tabs button')) b.onclick = () => showTab(b.dataset.tab!);
$('grip').onclick = () => {
  const now = document.body.dataset.sheet;
  sheet(now === 'half' ? 'full' : now === 'full' ? 'peek' : 'half');
};

const map = await createMap();
const store = new TrailStore();
const run = setupRun(map, { active: () => activity === 'run' && tab === 'run' });
const explore = setupExplore(map, store, { active: () => activity === 'hike', canSelect: () => tab !== 'plan' && activity === 'hike', onSelect: () => showTab('explore'), onHeat: (m) => run.setHeat(m) });
setupPlanner(map, { active: () => tab === 'plan', placeAt: explore.placeAt });
const cursor = () => { map.getCanvas().style.cursor = tab === 'plan' ? 'crosshair' : ''; };
$('tabs').addEventListener('click', cursor);
void setupWalks(map, store, { show: () => showTab('walks'), heatChanged: () => explore.loadHeat(true), openTrail: (t) => void explore.openTrail(t) });
if (localStorage.getItem('opentrails.activity') === 'run') showTab('run');
if (osmLogin === 'failed') alert('OpenStreetMap sign-in didn’t work. Please try again.');

watchForUpdate();

// ---------- Search ----------

const hits = $('hits');
const closeHits = () => { hits.hidden = true; };
$('search').onsubmit = async (e) => {
  e.preventDefault();
  const q = $<HTMLInputElement>('q').value.trim();
  if (!q) return;
  const note = (t: string) => hits.replaceChildren(h('li', {}, h('p', {}, t)));
  hits.hidden = false;
  note('Searching…');
  try {
    const found = await searchPlaces(q);
    if (!found.length) return note(`Nothing found for “${q}”.`);
    hits.replaceChildren(...found.map((f) => h('li', {}, h('button', { onclick: () => {
      closeHits();
      $<HTMLInputElement>('q').value = f.name;
      const [w, s, east, n] = f.bbox;
      // Small places: go close enough for trails to load. Regions: show the whole region.
      if (east - w < 0.6 && n - s < 0.6) explore.goTo(f.lon, f.lat, 13);
      else map.fitBounds([w, s, east, n], { padding: padding(), duration: 2500 });
    } }, f.name, h('small', {}, f.detail)))));
  } catch { note('Search isn’t answering. Try again in a moment.'); }
};
document.addEventListener('click', (e) => { if (!$('top').contains(e.target as Node)) closeHits(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeHits(); });
