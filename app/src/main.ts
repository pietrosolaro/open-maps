import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre finds its worker relative to its own module, which breaks once Vite bundles it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import './style.css';
import { type ColourMode, type PicosData, BAD, GOOD, OK, SAC, confidenceColour, escapeHtml, freshnessColour, trailPopupHtml } from './trails/trails.ts';
import { parseWalkFile } from './walks/parse.ts';
import { allWalks, deleteAllWalks, saveWalks } from './walks/store.ts';
import { connectStrava, disconnectStrava, fetchStravaTrack, fetchStravaWalks, stravaStatus } from './walks/strava.ts';
import type { Walk } from './walks/types.ts';
import { type Heatmap, fetchHeatmap, setSharing, shareWalks, sharingOn, unshareAll } from './heatmap/client.ts';

maplibregl.setWorkerUrl(workerUrl);

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------- Map ----------

const BASEMAPS = {
  topo: { label: 'Topo', tiles: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', attribution: 'Tiles © Esri' },
  satellite: { label: 'Satellite', tiles: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attribution: 'Tiles © Esri' },
  osm: { label: 'OSM', tiles: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '' },
} as const;
type Basemap = keyof typeof BASEMAPS;

const style: StyleSpecification = {
  version: 8,
  sources: Object.fromEntries(Object.entries(BASEMAPS).map(([k, b]) => [k, {
    type: 'raster', tiles: [b.tiles], tileSize: 256, maxzoom: k === 'osm' ? 19 : 17,
    attribution: `${b.attribution ? b.attribution + ' | ' : ''}© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors`,
  }])),
  layers: Object.keys(BASEMAPS).map((k) => ({ id: 'base-' + k, type: 'raster', source: k, layout: { visibility: k === 'topo' ? 'visible' : 'none' } })),
};

const map = new maplibregl.Map({
  container: 'map',
  style,
  bounds: [[-5.0, 43.15], [-4.75, 43.27]],
  maxBounds: [[-5.4, 42.95], [-4.35, 43.47]],
  minZoom: 9,
  maxZoom: 18,
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: false }), 'top-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left');
// Peak names overlap when zoomed out; show just the triangles until there's room.
const syncZoomClass = () => document.body.classList.toggle('far', map.getZoom() < 12.5);
map.on('zoom', syncZoomClass);
map.once('load', syncZoomClass);
if (import.meta.env.DEV) (window as unknown as { map: maplibregl.Map }).map = map;

const basemapBar = document.createElement('div');
basemapBar.className = 'basemaps';
for (const [key, b] of Object.entries(BASEMAPS) as [Basemap, (typeof BASEMAPS)[Basemap]][]) {
  const btn = document.createElement('button');
  btn.className = 'btn' + (key === 'topo' ? ' primary' : '');
  btn.textContent = b.label;
  btn.onclick = () => {
    for (const k of Object.keys(BASEMAPS)) map.setLayoutProperty('base-' + k, 'visibility', k === key ? 'visible' : 'none');
    basemapBar.querySelectorAll('button').forEach((x) => x.classList.toggle('primary', x === btn));
  };
  basemapBar.appendChild(btn);
}
$('map').appendChild(basemapBar);

// ---------- Trails ----------

let mode: ColourMode = 'sac';
const hiddenSac = new Set<string>();

const MODE_COLOUR: Record<ColourMode, maplibregl.ExpressionSpecification> = {
  sac: ['get', 'sacColour'],
  confidence: ['get', 'confColour'],
  freshness: ['get', 'freshColour'],
  // Trails on the heatmap shade from light to strong by number of people; the rest go grey.
  popularity: ['case', ['>', ['coalesce', ['feature-state', 'people'], 0], 0],
    ['interpolate', ['linear'], ['feature-state', 'people'], 1, '#f6c1dc', 10, '#ff4fa3', 40, '#b5006b'], '#9a9c90'],
};

let trailData: PicosData | null = null;
let heat: Heatmap | null = null;

async function loadHeatmap(fresh = false) {
  heat = await fetchHeatmap(fresh);
  if (!heat || !trailData) return;
  trailData.trails.forEach((t, i) => map.setFeatureState({ source: 'trails', id: i }, { people: heat!.trails[t.id] ?? 0 }));
}

function applyTrailStyle() {
  map.setPaintProperty('trails', 'line-color', MODE_COLOUR[mode]);
  map.setFilter('trails', hiddenSac.size ? ['!', ['in', ['get', 'sac'], ['literal', [...hiddenSac]]]] : null);
}

function renderLegend(data: PicosData) {
  const modes: [ColourMode, string][] = [['sac', 'Difficulty'], ['confidence', 'Confidence'], ['freshness', 'Freshness'], ['popularity', 'Popularity']];
  $('modes').replaceChildren(...modes.map(([m, label]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = m === mode ? 'on' : '';
    b.onclick = () => { mode = m; applyTrailStyle(); renderLegend(data); };
    return b;
  }));

  const item = (colour: string, title: string, desc: string) => {
    const el = document.createElement('div');
    el.className = 'legend-item';
    el.innerHTML = `<div class="swatch" style="background:${colour}"></div><div><b>${escapeHtml(title)}</b>${escapeHtml(desc)}</div>`;
    return el;
  };
  let items: HTMLElement[];
  if (mode === 'sac') {
    items = Object.entries(SAC).map(([k, info]) => {
      const n = data.trails.filter((t) => t.sac === k).length;
      const el = item(info.color, `${info.label} (${n})`, info.desc);
      el.classList.toggle('faded', hiddenSac.has(k));
      el.onclick = () => { hiddenSac.has(k) ? hiddenSac.delete(k) : hiddenSac.add(k); applyTrailStyle(); renderLegend(data); };
      return el;
    });
  } else if (mode === 'confidence') {
    items = [item(GOOD, 'High', '4+ contributors'), item(OK, 'Medium', '2–3 contributors'), item(BAD, 'Low', '1 contributor only')];
  } else if (mode === 'freshness') {
    items = [item(GOOD, 'Fresh', 'edited in the last 2 years'), item(OK, 'Ageing', '2–5 years'), item(BAD, 'Stale', 'over 5 years')];
  } else {
    const shown = heat ? Object.keys(heat.trails).length : 0;
    const k = heat?.minPeople ?? 5;
    const note = document.createElement('p');
    note.className = 'foot';
    note.textContent = !heat
      ? 'The heatmap isn\'t available on this server.'
      : `A trail shows once ${k} independent people have walked it. People walking together count once, and this week's walks appear next week. ` +
        (shown ? `${shown} trails so far.` : `No trail has ${k} walkers yet.`);
    items = [item('#b5006b', 'Popular', 'many independent walkers'), item('#f6c1dc', 'Walked', `at least ${k} people`), item('#9a9c90', 'Not enough data', 'difficulty still applies'), note];
  }
  $('legend').replaceChildren(...items);
}

async function loadTrails() {
  const data = (await (await fetch(import.meta.env.BASE_URL + 'data/picos.json')).json()) as PicosData;
  trailData = data;
  map.addSource('trails', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: data.trails.map((t, i) => ({
        type: 'Feature', id: i,
        properties: { i, sac: t.sac, sacColour: SAC[t.sac]?.color ?? '#888', confColour: confidenceColour(t), freshColour: freshnessColour(t) },
        geometry: { type: 'LineString', coordinates: t.coords },
      })),
    },
  });
  map.addLayer({ id: 'trails', type: 'line', source: 'trails', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 15, 4], 'line-opacity': 0.9 } });
  // Wider invisible line so trails are easy to tap on a phone.
  map.addLayer({ id: 'trails-hit', type: 'line', source: 'trails', paint: { 'line-width': 14, 'line-opacity': 0 } });
  applyTrailStyle();

  map.on('click', 'trails-hit', (e) => {
    const f = e.features?.[0];
    if (!f) return;
    new maplibregl.Popup({ maxWidth: '310px' }).setLngLat(e.lngLat).setHTML(trailPopupHtml(data.trails[f.properties.i as number], heat?.trails[data.trails[f.properties.i as number].id])).addTo(map);
  });
  map.on('mouseenter', 'trails-hit', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'trails-hit', () => { map.getCanvas().style.cursor = ''; });

  for (const p of data.peaks) {
    const el = document.createElement('div');
    el.className = 'peak';
    el.innerHTML = `▲<span> ${escapeHtml(p.name)} ${p.ele}</span>`;
    new maplibregl.Marker({ element: el, anchor: 'left' }).setLngLat([p.lon, p.lat]).addTo(map);
  }
  for (const h of data.huts) {
    const el = document.createElement('div');
    el.className = 'hut';
    el.textContent = '🏨';
    el.title = h.name;
    const popup = new maplibregl.Popup({ offset: 12 }).setHTML(`<div class="pc"><div class="pc-name">${escapeHtml(h.name)}</div><div class="pc-sub">refugio · ${h.ele} m</div><div class="warn">Call the guardian before you go: confirm route and snow conditions.</div></div>`);
    new maplibregl.Marker({ element: el }).setLngLat([h.lon, h.lat]).setPopup(popup).addTo(map);
  }
  await loadHeatmap();
  renderLegend(data);
}

// ---------- My walks ----------

let walks: Walk[] = [];
let selected: string | null = null;

function walksGeoJson(): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: walks.map((w) => ({
      type: 'Feature',
      properties: { id: w.id, sel: w.id === selected },
      geometry: { type: 'LineString', coordinates: w.coords.map((c) => [c[0], c[1]]) },
    })),
  };
}

function fitWalk(w: Walk) {
  const b = new maplibregl.LngLatBounds();
  for (const c of w.coords) b.extend([c[0], c[1]]);
  map.fitBounds(b, { padding: 60, maxZoom: 15 });
}

const fmtKm = (m: number) => (m / 1000).toFixed(1) + ' km';
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'no date');
const SOURCE_LABEL: Record<Walk['source'], string> = { file: 'file', strava_archive: 'strava', strava_api: 'strava', apple_health: 'health' };

function renderWalks() {
  (map.getSource('walks') as GeoJSONSource | undefined)?.setData(walksGeoJson());
  $('walk-count').textContent = walks.length ? `(${walks.length})` : '';
  const sorted = [...walks].sort((a, b) => (b.startTime ?? '').localeCompare(a.startTime ?? ''));
  $('walk-list').replaceChildren(...sorted.map((w) => {
    const li = document.createElement('li');
    li.className = w.id === selected ? 'sel' : '';
    li.innerHTML = `<b title="${escapeHtml(w.name)}">${escapeHtml(w.name)}</b><span class="src ${w.source}">${SOURCE_LABEL[w.source]}</span>
      <small>${fmtDate(w.startTime)} · ${fmtKm(w.distanceM)} · ${escapeHtml(w.sport)}${w.preview ? ' · preview' : ''}</small>`;
    li.onclick = () => selectWalk(w);
    return li;
  }));
}

async function selectWalk(w: Walk) {
  selected = w.id;
  renderWalks();
  fitWalk(w);
  // Strava list results are simplified routes; fetch the real track when someone looks at one.
  // Done on demand because Strava's rate limit is shared by every user of the app.
  if (w.preview && w.source === 'strava_api') {
    try {
      const coords = await fetchStravaTrack(w.id);
      if (coords.length > 1) {
        const full: Walk = { ...w, coords, preview: false };
        await saveWalks([full]);
        walks = walks.map((x) => (x.id === w.id ? full : x));
        renderWalks();
      }
    } catch (e) {
      setStatus(`Couldn't load the full Strava track: ${(e as Error).message}`, true);
    }
  }
}

function setStatus(text: string, err = false) {
  const el = $('import-status');
  el.textContent = text;
  el.className = 'status' + (err ? ' err' : '');
}

async function importFiles(files: FileList | File[]) {
  const list = [...files];
  if (!list.length) return;
  setStatus(`Reading ${list.length} file${list.length > 1 ? 's' : ''}…`);
  const found: Walk[] = [];
  const skipped: string[] = [];
  for (const f of list) {
    const r = parseWalkFile(f.name, new Uint8Array(await f.arrayBuffer()));
    found.push(...r.walks);
    skipped.push(...r.skipped.map((s) => `${s.file}: ${s.reason}`));
  }
  const added = await saveWalks(found);
  walks = await allWalks();
  renderWalks();
  void shareIfOn(found);
  setStatus(`Imported ${found.length} walk${found.length === 1 ? '' : 's'} (${added} new).` + (skipped.length ? `\nSkipped ${skipped.length}:\n` + skipped.slice(0, 5).join('\n') + (skipped.length > 5 ? '\n…' : '') : ''), found.length === 0);
  if (found.length) {
    const b = new maplibregl.LngLatBounds();
    for (const w of found) for (const c of w.coords) b.extend([c[0], c[1]]);
    map.fitBounds(b, { padding: 40, maxZoom: 15 });
  }
}

async function renderStrava() {
  const el = $('strava');
  const s = await stravaStatus();
  const btn = (label: string, cls: string, fn: () => void) => {
    const b = document.createElement('button');
    b.className = 'btn ' + cls;
    b.textContent = label;
    b.onclick = fn;
    return b;
  };
  if (!s.configured) {
    el.replaceChildren(Object.assign(document.createElement('span'), { textContent: 'Strava isn\'t set up on this server yet. Use the Strava archive below instead.' }));
  } else if (!s.connected) {
    el.replaceChildren(btn('Connect with Strava', 'strava', connectStrava));
  } else {
    const who = Object.assign(document.createElement('span'), { textContent: `Connected as ${s.athlete || 'Strava athlete'}` });
    el.replaceChildren(
      who,
      btn('Import walks & hikes', 'strava', async () => {
        try {
          setStatus('Fetching walks from Strava…');
          const got = await fetchStravaWalks((n) => setStatus(`Fetching walks from Strava… ${n} so far`));
          const added = await saveWalks(got);
          walks = await allWalks();
          renderWalks();
          void shareIfOn(got);
          setStatus(`Strava: ${got.length} walks and hikes (${added} new). Tap one to load its full track.`);
        } catch (e) {
          setStatus(`Strava import failed: ${(e as Error).message}`, true);
        }
      }),
      btn('Disconnect', '', async () => { await disconnectStrava(); renderStrava(); }),
      shareToggle(),
    );
  }
  const flag = new URLSearchParams(location.search).get('strava');
  if (flag) {
    const msg: Record<string, string> = {
      connected: 'Strava connected.',
      denied: 'Strava access was declined.',
      need_activity_scope: 'Please allow access to your activities (including private ones) so we can import your walks.',
      error: 'Strava login failed. Please try again.',
    };
    setStatus(msg[flag] ?? '', flag !== 'connected');
    history.replaceState(null, '', location.pathname);
    showTab('walks');
  }
}

// ---------- Sharing to the heatmap (opt-in, needs Strava: one Strava account = one person) ----------

async function refreshHeatmap() {
  await loadHeatmap(true);
  if (trailData) renderLegend(trailData);
}

async function shareIfOn(list: Walk[]) {
  if (!sharingOn() || !trailData || !list.length) return;
  try {
    const r = await shareWalks(list, trailData.trails);
    $('share-status').textContent = `Shared ${r.shared} walk${r.shared === 1 ? '' : 's'} that use mapped trails.`;
    await refreshHeatmap();
  } catch (e) {
    $('share-status').textContent = `Couldn't share walks: ${(e as Error).message}`;
  }
}

function shareToggle(): HTMLElement {
  const box = document.createElement('div');
  box.className = 'share';
  box.innerHTML = `<label><input type="checkbox" id="share-walks"> Add my walks to the anonymous heatmap</label>
    <small>Matched to trails on this device. We upload only which trails you walked and the week, never your GPS track.
    The first and last few hundred metres of each walk are ignored. Untick to remove everything you shared.</small>
    <div id="share-status"></div>`;
  const cb = box.querySelector('input')!;
  cb.checked = sharingOn();
  cb.onchange = async () => {
    setSharing(cb.checked);
    const status = box.querySelector('#share-status')!;
    if (cb.checked) await shareIfOn(walks);
    else {
      status.textContent = `Removed ${await unshareAll()} shared walks.`;
      await refreshHeatmap();
    }
  };
  return box;
}

function showTab(tab: string) {
  document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $('tab-trails').hidden = tab !== 'trails';
  $('tab-walks').hidden = tab !== 'walks';
}

// ---------- Wiring ----------

document.querySelectorAll<HTMLButtonElement>('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab!)));
$('clear-walks').onclick = async () => {
  if (!confirm('Delete all imported walks from this browser?')) return;
  await deleteAllWalks();
  walks = [];
  selected = null;
  renderWalks();
};
$<HTMLInputElement>('files').onchange = (e) => importFiles((e.target as HTMLInputElement).files ?? []);
window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
window.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dragging');
  if (e.dataTransfer?.files.length) { showTab('walks'); importFiles(e.dataTransfer.files); }
});

map.on('load', async () => {
  await loadTrails();
  map.addSource('walks', { type: 'geojson', data: walksGeoJson() });
  map.addLayer({ id: 'walks', type: 'line', source: 'walks', layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#2f7dd1', 'line-width': ['case', ['get', 'sel'], 5, 2.5], 'line-opacity': ['case', ['get', 'sel'], 1, 0.75] } });
  walks = await allWalks();
  renderWalks();
});
renderStrava();
