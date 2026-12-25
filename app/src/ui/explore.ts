// Explore: trails for wherever the map is, coloured by difficulty or by how far to trust them.
import { type AppMap, type maplibregl, TRAIL_LAYERS, fit, fly, setData } from '../map.ts';
import { cellBbox, cellOf, cellsFor, intersects, type Bbox, type CellKey } from '../osm/cells.ts';
import { bboxOf } from '../osm/fetch.ts';
import { fetchHistory } from '../osm/history.ts';
import type { TrailStore } from '../osm/store.ts';
import { type Heatmap, fetchHeatmap } from '../heatmap/client.ts';
import { type ColourMode, type History, type Place, type Trail, FAIR, GOOD, POOR, SAC, UNKNOWN, UNRATED, confidenceColour, freshnessColour, sacInfo, sacName, trailNotes } from '../trails/trails.ts';
import { haversineM, trackLengthM } from '../walks/types.ts';
import { checkForm } from './check.ts';
import { $, h, km, niceDate } from './dom.ts';

const MIN_ZOOM = 12;
const START: [string, number, number][] = [
  ['Picos de Europa', -4.83, 43.19], ['Zermatt', 7.72, 46.0], ['Dolomites', 12.3, 46.61], ['Lake District', -3.2, 54.46],
  ['Yosemite', -119.55, 37.74], ['Torres del Paine', -72.98, -50.95], ['Annapurna', 83.82, 28.53], ['Tongariro', 175.64, -39.14],
];
const popColour = (n: number) => (n >= 25 ? '#8f0052' : n >= 10 ? '#d6257f' : n > 0 ? '#ef7fb5' : UNKNOWN);

export function setupExplore(map: AppMap, store: TrailStore, opts: { canSelect: () => boolean; onSelect: () => void }) {
  const root = $('tab-explore');
  let mode: ColourMode = 'sac';
  const hidden = new Set<string>();
  let heat: Heatmap | null = null;
  let state: 'far' | 'loading' | 'ready' | 'error' = 'far';
  let selected: { trail: Trail; history: History | null; form: HTMLElement; failed?: boolean } | { place: Place } | null = null;
  let view = 0;
  let editsFailed = false;

  const viewCells = (): CellKey[] => { const b = map.getBounds(); 
    const c = map.getCenter();
    const from = (k: CellKey) => { const [w, s, e, n] = cellBbox(k); return Math.hypot((w + e) / 2 - c.lng, (s + n) / 2 - c.lat); };
    // Nearest the middle first, so what the user is looking at appears first.
    return cellsFor([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()] as Bbox).sort((p, q) => from(p) - from(q));
  };

  function draw() {
    setData(map, 'trails', store.trails().map((t) => ({
      type: 'Feature',
      properties: { id: t.id, level: t.sac || '0', sac: sacInfo(t.sac).colour, confidence: confidenceColour(t.version), freshness: freshnessColour(t.edited), popularity: popColour(heat?.trails[t.id] ?? 0) },
      geometry: { type: 'LineString', coordinates: t.coords },
    })));
    setData(map, 'places', store.places().map((p) => ({
      type: 'Feature',
      properties: { id: p.id, kind: p.kind, rank: p.kind === 'hut' ? -1e5 : -(p.ele ?? 0), label: p.name + (p.ele ? `\n${p.ele} m` : '') },
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
    })));
  }

  function restyle() {
    const levels = [...hidden].map((l) => l || '0');
    for (const id of TRAIL_LAYERS) map.setPaintProperty(id, 'line-color', ['get', mode]);
    map.setFilter('trails', ['all', ['!=', ['get', 'level'], '0'], ['!', ['in', ['get', 'level'], ['literal', levels]]]]);
    map.setFilter('trails-unrated', ['all', ['==', ['get', 'level'], '0'], ['!', ['in', ['get', 'level'], ['literal', levels]]]]);
    for (const id of ['trails-casing', 'trails-hit']) map.setFilter(id, ['!', ['in', ['get', 'level'], ['literal', levels]]]);
  }

  async function refresh() {
    const mine = ++view;
    if (map.getZoom() < MIN_ZOOM) { state = 'far'; render(); return; }
    const cells = viewCells();
    state = store.has(cells) ? 'ready' : 'loading';
    render();
    if (state === 'ready') return void loadEdits();
    try {
      await store.load(cells, { wanted: () => mine === view, onProgress: () => { draw(); if (mine === view) render(); } });
      if (mine === view) state = 'ready';
    } catch {
      if (mine === view) state = 'error';
    }
    if (mine === view) { render(); void loadEdits(); }
  }

  /** Edit dates come from a different server, so they're fetched only when a view needs them. */
  async function loadEdits() {
    if (mode !== 'confidence' && mode !== 'freshness') return;
    editsFailed = false;
    try { await store.loadEdits(viewCells(), draw); } catch { editsFailed = true; }
    render();
  }

  function select(s: typeof selected) {
    selected = s;
    map.setFilter('trail-selected', ['==', ['get', 'id'], s && 'trail' in s ? s.trail.id : '']);
    if (s) opts.onSelect();
    render();
    $('scroll').scrollTop = 0;
  }

  async function openTrail(trail: Trail) {
    const s: { trail: Trail; history: History | null; form: HTMLElement; failed?: boolean } = { trail, history: null, form: checkForm(trail, () => {}) };
    select(s);
    try { s.history = await fetchHistory(trail.osmId); } catch { s.failed = true; }
    if (selected === s) render();
  }

  const back = () => h('button', { class: 'back', onclick: () => select(null) }, '← All trails');

  function trailView(t: Trail, hist: History | null, form: HTMLElement, failed?: boolean) {
    const people = heat?.trails[t.id];
    const last = hist?.entries.at(-1);
    const what = (e: History['entries'][number]) => ({ rated: `Rated T${e.sac}`, rerated: `Changed to T${e.sac}`, unrated: 'Rating removed', other: 'Other edit' })[e.change];
    return [
      back(),
      h('h1', {}, t.name || 'Unnamed trail'),
      h('span', { class: 'grade', c: sacInfo(t.sac).colour }, sacName(t.sac)),
      h('ul', { class: 'notes' },
        people ? h('li', { class: 'ok' }, `Walked by ${people} independent people.`) : null,
        trailNotes(t, hist).map((n) => h('li', { class: n.good ? 'ok' : '' }, n.text))),
      h('dl', { class: 'facts' },
        h('dt', {}, 'Length'), h('dd', {}, km(trackLengthM(t.coords))),
        t.surface ? [h('dt', {}, 'Surface'), h('dd', {}, t.surface.replaceAll('_', ' '))] : null,
        t.visibility ? [h('dt', {}, 'Visibility'), h('dd', {}, t.visibility.replaceAll('_', ' '))] : null,
        last ? [h('dt', {}, 'Last edit'), h('dd', {}, `${niceDate(last.date)} by ${last.user}`)] : null),
      form.childElementCount ? [h('h2', {}, 'Been here?'), form] : null,
      h('h2', {}, 'Edit history'),
      hist ? [
        h('p', { class: 'soft' }, `${hist.entries.length} ${hist.entries.length === 1 ? 'edit' : 'edits'} by ${hist.people} ${hist.people === 1 ? 'person' : 'people'}`),
        h('table', {}, h('tbody', {}, [...hist.entries].reverse().slice(0, 40).map((e) => h('tr', {}, h('td', {}, e.date), h('td', {}, e.user), h('td', {}, what(e)))))),
      ] : h('p', { class: 'soft' }, failed ? 'OpenStreetMap didn’t answer. Tap the trail again to retry.' : 'Loading…'),
      h('p', { class: 'note' }, h('a', { class: 'link', href: `https://www.openstreetmap.org/way/${t.osmId}`, target: '_blank', rel: 'noopener' }, 'View or fix on OpenStreetMap')),
    ];
  }

  function placeView(p: Place) {
    const site = /^https?:\/\//.test(p.website) && URL.canParse(p.website) ? p.website : '';
    return [
      back(),
      h('h1', {}, p.name),
      h('dl', { class: 'facts' },
        h('dt', {}, 'Type'), h('dd', {}, { peak: 'Peak', hut: 'Mountain hut', shelter: 'Unstaffed shelter' }[p.kind]),
        p.ele ? [h('dt', {}, 'Height'), h('dd', {}, `${p.ele} m`)] : null,
        p.phone ? [h('dt', {}, 'Phone'), h('dd', {}, h('a', { class: 'link', href: 'tel:' + p.phone.replace(/[^\d+]/g, '') }, p.phone))] : null,
        site ? [h('dt', {}, 'Website'), h('dd', {}, h('a', { class: 'link', href: site, target: '_blank', rel: 'noopener' }, new URL(site).hostname))] : null),
      p.kind === 'hut' ? h('div', { class: 'warnbox' }, 'Call the hut before you go to confirm it’s open and ask about trail and snow conditions.') : null,
    ];
  }

  function legend(trails: Trail[]) {
    if (mode === 'sac') {
      return [...Object.entries(SAC), ['', UNRATED] as const].filter(([level]) => hidden.has(level) || trails.some((t) => t.sac === level)).map(([level, info]) => h('li', {},
        h('button', { 'aria-pressed': String(!hidden.has(level)), title: 'Show or hide on the map', onclick: () => { hidden.has(level) ? hidden.delete(level) : hidden.add(level); restyle(); render(); } },
          h('i', { c: info.colour, class: level ? '' : 'dash' }), h('span', {}, h('b', {}, level ? `T${level} ${info.label}` : info.label), h('small', {}, info.desc)),
          h('span', { class: 'n' }, trails.filter((t) => t.sac === level).length))));
    }
    const k = heat?.minPeople ?? 5;
    const rows: [string, string, string][] = mode === 'confidence' ? [[GOOD, 'Well checked', 'Edited 4 or more times'], [FAIR, 'Checked', 'Edited 2 or 3 times'], [POOR, 'Unchecked', 'Mapped once, never revisited']]
      : mode === 'freshness' ? [[GOOD, 'Fresh', 'Edited in the last 2 years'], [FAIR, 'Ageing', '2 to 5 years ago'], [POOR, 'Stale', 'More than 5 years ago']]
        : [[popColour(25), 'Very popular', '25 or more people'], [popColour(10), 'Popular', '10 or more people'], [popColour(1), 'Walked', `At least ${k} people`], [UNKNOWN, 'Not enough walkers yet', 'Says nothing about safety']];
    return rows.map(([c, a, b]) => h('li', {}, h('div', {}, h('i', { c }), h('span', {}, h('b', {}, a), h('small', {}, b)))));
  }

  /** Trails on screen, leaving out any that are entirely behind the panel. */
  function inView(): Trail[] {
    const b = map.getBounds(), box: Bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
    const found = store.trails(viewCells()).filter((t) => intersects(bboxOf(t.coords), box));
    if (found.length > 100) return found; // too many for the odd covered one to matter
    const panel = $('panel').getBoundingClientRect();
    return found.filter((t) => {
      const on = t.coords.map((c) => map.project(c)).filter((q) => q.x >= 0 && q.y >= 0 && q.x <= window.innerWidth && q.y <= window.innerHeight);
      return !on.length || on.some((q) => q.x < panel.left || q.x > panel.right || q.y < panel.top || q.y > panel.bottom);
    });
  }

  const highlight = (id: string) => map.setFilter('trail-selected', ['==', ['get', 'id'], id]);

  /** With only a few trails around, list them, so nobody has to hunt for them on the map. */
  function shortList(trails: Trail[]) {
    if (!trails.length || trails.length > 12) return null;
    return [h('h2', {}, 'Trails in view'), h('ul', { class: 'list' }, trails.map((t) => h('li', { onmouseenter: () => highlight(t.id), onmouseleave: () => highlight('') },
      h('button', { onclick: () => { fit(map, t.coords, 15.5); void openTrail(t); } }, h('b', {}, t.name || 'Unnamed trail'), h('small', {}, `${km(trackLengthM(t.coords))}, ${sacName(t.sac).toLowerCase().replace(/^t(\d)/, 'T$1')}`)))))];
  }

  function overview() {
    if (state === 'far') {
      return [
        h('h1', {}, 'Where are you walking?'),
        h('p', { class: 'soft', style: 'margin-top:8px' }, 'Search for a place or zoom in to see every trail, how hard it is, and how far you can trust the map.'),
        h('div', { class: 'chips' }, START.map(([name, lon, lat]) => h('button', { onclick: () => goTo(lon, lat, 12.6) }, name))),
      ];
    }
    const trails = inView();
    const modes: [ColourMode, string][] = [['sac', 'Difficulty'], ['confidence', 'Checked'], ['freshness', 'Freshness'], ['popularity', 'Popular']];
    return [
      h('div', { class: 'status', role: 'status' },
        state === 'loading' ? [h('span', { class: 'spin' }), h('span', {}, trails.length ? `${trails.length} trail sections, loading more…` : 'Loading trails…')]
          : state === 'error' ? [h('span', { class: 'err' }, 'The free trail servers are busy.'), h('button', { class: 'btn small', onclick: () => void refresh() }, 'Try again')]
            : h('span', {}, trails.length ? [h('b', {}, `${trails.length} trail ${trails.length === 1 ? 'section' : 'sections'}`), ' in view. Tap one for details.'] : noTrails())),
      h('div', { class: 'seg' }, modes.map(([m, label]) => h('button', { 'aria-pressed': String(m === mode), onclick: () => { mode = m; restyle(); render(); void loadEdits(); } }, label))),
      h('ul', { class: 'legend' }, legend(trails)),
      mode === 'popularity' ? h('p', { class: 'soft', style: 'margin-top:10px' }, heat
        ? `A trail counts once ${heat.minPeople} independent people have walked it. Groups count once, and this week’s walks appear next week.`
        : 'The popularity map isn’t switched on yet.') : null,
      editsFailed && (mode === 'confidence' || mode === 'freshness') ? h('p', { class: 'note err' }, 'OpenStreetMap didn’t send the edit dates. Grey trails are unknown.') : null,
      shortList(trails),
      mode !== 'sac' ? h('p', { class: 'soft', style: 'margin-top:10px' }, 'Dashed trails have no difficulty rating.') : null,
    ];
  }

  function render() {
    const content = selected ? ('trail' in selected ? trailView(selected.trail, selected.history, selected.form, selected.failed) : placeView(selected.place)) : overview();
    root.replaceChildren(...h('div', {}, ...((content as unknown[]).flat() as never[])).childNodes);
  }

  /** Flies to a place and starts loading its trails right away, so they're ready on arrival. */
  function goTo(lon: number, lat: number, zoom: number) {
    const perPx = 360 / (512 * 2 ** zoom), w = (window.innerWidth / 2) * perPx, hgt = (window.innerHeight / 2) * perPx * Math.cos((lat * Math.PI) / 180);
    void store.load([cellOf(lon, lat), ...cellsFor([lon - w, lat - hgt, lon + w, lat + hgt])]).then(draw, () => {});
    fly(map, lon, lat, zoom);
  }

  /** The closest loaded trail to the middle of the map, for views that have none. */
  function nearest(): { trail: Trail; metres: number } | null {
    const c = map.getCenter();
    let best: { trail: Trail; metres: number } | null = null;
    for (const trail of store.trails(viewCells())) for (const p of trail.coords) {
      const metres = haversineM([c.lng, c.lat], p);
      if (!best || metres < best.metres) best = { trail, metres };
    }
    return best;
  }
  function noTrails() {
    const n = nearest();
    return n ? ['No trails on screen. ', h('button', { class: 'link', onclick: () => fit(map, n.trail.coords, 14) }, `Go to the nearest, ${km(n.metres)} away`)]
      : ['No mapped trails here. Try zooming out or moving the map.'];
  }

  const placeAt = (at: maplibregl.Point) => {
    const f = map.queryRenderedFeatures(at, { layers: ['places'] })[0];
    return f && store.places().find((p) => p.id === f.properties.id);
  };
  map.on('click', (e) => {
    if (!opts.canSelect()) return;
    const place = placeAt(e.point);
    if (place) return select({ place });
    const hit = map.queryRenderedFeatures(e.point, { layers: ['trails-hit'] })[0];
    const t = hit && store.trail(hit.properties.id as string);
    if (t) void openTrail(t);
  });
  for (const id of ['trails-hit', 'places']) {
    map.on('mouseenter', id, () => { if (opts.canSelect()) map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { if (opts.canSelect()) map.getCanvas().style.cursor = ''; });
  }
  let timer = 0;
  map.on('moveend', () => { clearTimeout(timer); timer = window.setTimeout(() => void refresh(), 350); });

  async function loadHeat(fresh = false) { heat = await fetchHeatmap(fresh); draw(); render(); }
  restyle();
  void refresh();
  void loadHeat();
  return { loadHeat, openTrail, placeAt, goTo };
}
