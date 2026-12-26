import '@fontsource-variable/source-sans-3';
import { HIKE_LAYERS, createMap, padding, showLayers } from './map.ts';
import './style.css'; // after the map's own styles, so ours win
import { TrailStore } from './osm/store.ts';
import { finishSignIn } from './osm/edit.ts';
import { searchPlaces } from './osm/search.ts';
import { startOffline } from './find/offline.ts';
import { setupFind } from './ui/find.ts';
import { setupExplore } from './ui/explore.ts';
import { setupPlanner } from './ui/planner.ts';
import { RUN_LAYERS, setupRun } from './ui/run.ts';
import { watchForUpdate } from './ui/update.ts';
import { setupWalks } from './ui/walks.ts';
import { $, h } from './ui/dom.ts';

// Coming back from an OpenStreetMap login: finish it before the map reads the address bar.
const osmLogin = await finishSignIn();

// A hike someone sent. Taken out of the address bar before the map starts using it for the view.
const sent = location.hash.match(/^#hike=([\w-]+)/)?.[1];
if (sent) history.replaceState(null, '', location.pathname);
void startOffline();

let mode: 'find' | 'tools' = 'find';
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

const mapReady = createMap();
const find = setupFind(mapReady, { active: () => mode === 'find', sheet, openTools: () => void mapReady.then(() => setMode('tools')) });
if (!sent) find.render();
else if (!find.openLink(sent)) { find.render(); alert('This link is damaged, so we can’t open the hike. Ask your friend to send it again.'); }

const map = await mapReady;
const store = new TrailStore();
const run = setupRun(map, { active: () => mode === 'tools' && activity === 'run' && tab === 'run' });
const explore = setupExplore(map, store, { active: () => mode === 'tools' && activity === 'hike', canSelect: () => mode === 'tools' && tab !== 'plan' && activity === 'hike', onSelect: () => showTab('explore'), onHeat: (m) => run.setHeat(m) });
setupPlanner(map, { active: () => mode === 'tools' && tab === 'plan', placeAt: explore.placeAt });
const cursor = () => { map.getCanvas().style.cursor = tab === 'plan' ? 'crosshair' : ''; };
$('tabs').addEventListener('click', cursor);
void setupWalks(map, store, { show: () => showTab('walks'), heatChanged: () => explore.loadHeat(true), openTrail: (t) => void explore.openTrail(t) });
if (osmLogin === 'failed') alert('OpenStreetMap sign-in didn’t work. Please try again.');

watchForUpdate();

// ---------- Finding a hike, with the full map one tap away ----------

function setMode(next: typeof mode, redraw = true) {
  mode = next;
  document.body.dataset.mode = mode;
  $('find').hidden = mode !== 'find';
  for (const t of ['explore', 'run', 'plan', 'walks']) $('tab-' + t).hidden = mode === 'find' || t !== tab;
  showLayers(map, HIKE_LAYERS, mode === 'tools' && activity === 'hike');
  showLayers(map, RUN_LAYERS, mode === 'tools' && activity === 'run');
  map.setPaintProperty('alternates', 'line-color', mode === 'find' ? '#14201a' : '#55635b');
  map.setPaintProperty('alternates', 'line-opacity', mode === 'find' ? 0.85 : 0.55);
  if (mode === 'find') { if (redraw) find.render(); }
  else { find.clear(); sheet('half'); void (activity === 'run' ? run.refresh() : explore.refresh()); }
}
$('tofind').onclick = () => setMode('find');
setMode('find', false); // the screens are already up
if (osmLogin === 'ok') setMode('tools');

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
