// Run: good places to run near wherever the map is, estimated from the map itself.
import { type AppMap, fit, setData } from '../map.ts';
import { type Bbox, type CellKey, cellBbox, cellsFor, intersects } from '../osm/cells.ts';
import { bboxOf } from '../osm/fetch.ts';
import { readCell, writeCells } from '../osm/cache.ts';
import { type Level, type RunCell, type RunNetwork, type RunStretch, fetchRunCell, rateRunning } from '../run/run.ts';
import type { Heatmap } from '../heatmap/client.ts';
import { popColour } from './explore.ts';
import { $, h, km } from './dom.ts';

const MIN_ZOOM = 12.5;
export const RUN_LAYERS = ['run-glow', 'run', 'run-selected', 'run-hit'];
export const LEVELS: Record<Level, { colour: string; label: string; desc: string }> = {
  great: { colour: '#e0245e', label: 'Great', desc: 'Traffic-free, long, by water or greenery' },
  good: { colour: '#f58a1f', label: 'Good', desc: 'Pleasant path, or a street beside a lake' },
  ok: { colour: '#8d6fc4', label: 'OK', desc: 'Traffic-free, but short or plain' },
};

export function setupRun(map: AppMap, opts: { active: () => boolean }) {
  const root = $('tab-run');
  const cells = new Map<CellKey, RunCell>();
  let rated: ReturnType<typeof rateRunning> = { ways: [], networks: [] };
  let state: 'far' | 'loading' | 'ready' | 'error' = 'far';
  let selected: RunStretch | null = null;
  let view = 0;
  let heat: Heatmap | null = null;
  let runners = false; // colour by people who ran there instead of by the estimate
  const hasRuns = () => heat !== null && Object.keys(heat.runs).length > 0;

  const viewBox = (): Bbox => { const b = map.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]; };

  function look(w: RunStretch) {
    if (!runners) return { colour: LEVELS[w.level].colour, rank: { great: 2, good: 1, ok: 0 }[w.level] };
    const n = heat?.runs[w.id] ?? 0;
    return { colour: popColour(n), rank: n >= 10 ? 2 : n ? 1 : 0 };
  }

  function draw() {
    setData(map, 'run', rated.ways.map((w) => ({
      type: 'Feature', properties: { id: w.id, ...look(w) }, geometry: { type: 'LineString', coordinates: w.coords },
    })));
  }
  const highlight = (ids: string[]) => map.setFilter('run-selected', ['in', ['get', 'id'], ['literal', ids]]);

  async function refresh() {
    if (!opts.active()) return;
    const mine = ++view;
    if (map.getZoom() < MIN_ZOOM) { state = 'far'; render(); return; }
    const c = map.getCenter();
    const wanted = cellsFor(viewBox()).sort((a, b) => dist(a) - dist(b));
    function dist(k: CellKey) { const [w, s, e, n] = cellBbox(k); return Math.hypot((w + e) / 2 - c.lng, (s + n) / 2 - c.lat); }
    const missing = wanted.filter((k) => !cells.has(k));
    state = missing.length ? 'loading' : 'ready';
    render();
    try {
      for (const k of missing) {
        if (mine !== view) return;
        let cell = await readCell<RunCell>('run2:' + k);
        if (!cell) { cell = await fetchRunCell(k); void writeCells(new Map([['run2:' + k, cell]])); }
        cells.set(k, cell);
        while (cells.size > 16) cells.delete(cells.keys().next().value!);
        rated = rateRunning([...cells.values()]);
        draw();
        if (mine === view) render();
      }
      if (mine === view) state = 'ready';
    } catch { if (mine === view) state = 'error'; }
    if (mine === view) render();
  }

  function select(s: RunStretch | null) {
    selected = s;
    highlight(s ? [s.id] : []);
    render();
    $('scroll').scrollTop = 0;
  }

  const title = (n: RunNetwork) => n.name || (n.water ? 'Waterside paths' : n.green ? 'Park paths' : 'Unnamed paths');

  function detail(w: RunStretch) {
    const ok = (t: string) => h('li', { class: 'ok' }, t), no = (t: string) => h('li', {}, t);
    return [
      h('button', { class: 'back', onclick: () => select(null) }, '← All places to run'),
      h('h1', {}, w.name || title(w.network)),
      h('span', { class: 'grade', c: LEVELS[w.level].colour }, `${LEVELS[w.level].label} for running`),
      h('ul', { class: 'notes' },
        w.street ? no('On a street, so you share it with traffic.') : ok('Away from motor traffic.'),
        w.water ? ok('Runs beside water.') : null, w.green ? ok('Through a park or greenery.') : null,
        w.route !== null ? ok(w.route ? `On a signed route: ${w.route}.` : 'On a signed route.') : null,
        w.busy ? no('Next to a big road.') : null,
        w.network.metres >= 1000 ? ok(`Joins ${km(w.network.metres)} of connected paths.`) : no(`Only ${km(w.network.metres)} of connected paths.`),
        w.lit === 'yes' ? ok('Lit at night.') : w.lit === 'no' ? no('Not lit at night.') : null),
      h('dl', { class: 'facts' }, h('dt', {}, 'This part'), h('dd', {}, km(w.metres)), w.surface ? [h('dt', {}, 'Surface'), h('dd', {}, w.surface.replaceAll('_', ' '))] : null),
      heat?.runs[w.id] ? h('p', {}, h('b', {}, `${heat.runs[w.id]} people`), ' have run here.') : null,
      h('p', { class: 'soft note' }, 'The rating is estimated from the map, not from real runs. Check it’s open and safe before you go.'),
    ];
  }

  function overview() {
    if (state === 'far') return [h('h1', {}, 'Where do you want to run?'), h('p', { class: 'soft', style: 'margin-top:8px' }, 'Search for a place or zoom in to see the best paths, parks and watersides.')];
    const box = viewBox(), seen = (w: RunStretch) => intersects(bboxOf(w.coords), box);
    const best = rated.networks.filter((n) => n.ways.some(seen)).slice(0, 8);
    return [
      h('div', { class: 'status', role: 'status' }, state === 'loading' ? [h('span', { class: 'spin' }), 'Finding good places to run…']
        : state === 'error' ? [h('span', { class: 'err' }, 'The free map server isn’t answering.'), h('button', { class: 'btn small', onclick: () => void refresh() }, 'Try again')]
          : best.length ? 'Tap a path to see why it’s rated that way.' : 'No long running paths here. Try zooming out or moving the map.'),
      hasRuns() ? h('div', { class: 'seg' }, ([[false, 'Estimate'], [true, 'Runners']] as const).map(([on, label]) => h('button', { 'aria-pressed': String(runners === on), onclick: () => { runners = on; draw(); render(); } }, label))) : null,
      h('ul', { class: 'legend' }, (runners ? [[popColour(25), 'Very popular', '25 or more people'], [popColour(10), 'Popular', '10 or more people'], [popColour(1), 'Run', `At least ${heat!.minPeople} people`], [popColour(0), 'No data yet', 'Says nothing about how good it is']]
        : Object.values(LEVELS).map((l) => [l.colour, l.label, l.desc])).map(([c, a, b]) => h('li', {}, h('div', {}, h('i', { c }), h('span', {}, h('b', {}, a), h('small', {}, b)))))),
      best.length ? [h('h2', {}, 'Best in view'), h('ul', { class: 'list' }, best.map((n) => h('li', { onmouseenter: () => highlight(n.ways.map((w) => w.id)), onmouseleave: () => highlight([]) },
        h('button', { onclick: () => { highlight(n.ways.map((w) => w.id)); fit(map, n.ways.flatMap((w) => w.coords)); } }, h('b', {}, title(n)),
          h('small', {}, `${km(n.metres)} of paths${n.water && n.green ? ', water and greenery' : n.water ? ', by water' : n.green ? ', greenery' : ''}`)))))] : null,
      h('p', { class: 'soft note' }, runners ? `A path counts once ${heat!.minPeople} independent people have run it. Groups count once, and this week’s runs appear next week.`
        : 'Estimated from the map: traffic, water, greenery, signed routes and how far the paths connect. It isn’t a count of runners.'),
    ];
  }

  function render() {
    root.replaceChildren(...h('div', {}, ...((selected ? detail(selected) : overview()) as unknown[]).flat() as never[]).childNodes);
  }

  map.on('click', (e) => {
    if (!opts.active()) return;
    const f = map.queryRenderedFeatures(e.point, { layers: ['run-hit'] })[0];
    const w = f && rated.ways.find((x) => x.id === f.properties.id);
    if (w) select(w);
  });
  let timer = 0;
  map.on('moveend', () => { clearTimeout(timer); timer = window.setTimeout(() => void refresh(), 350); });
  render();
  return { refresh, setHeat: (m: Heatmap | null) => { heat = m; if (!hasRuns()) runners = false; draw(); render(); } };
}
