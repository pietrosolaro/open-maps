// The map itself: base map, terrain, and the layers the rest of the app draws into.
import * as maplibregl from 'maplibre-gl';
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
// MapLibre finds its worker relative to its own module, which breaks once Vite bundles it.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import mlcontour from 'maplibre-contour';
import { h } from './ui/dom.ts';

maplibregl.setWorkerUrl(workerUrl);

const VIEW_KEY = 'opentrails.view';
const FONT = ['Noto Sans Regular'];
/** Neutral on purpose: a marked route can be any difficulty, so it mustn't look like a level. */
export const WIDE_ROUTE = '#5b6b7a';
export const TRAIL_LAYERS = ['trails', 'trails-unrated'];

const dem = new mlcontour.DemSource({ url: 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png', encoding: 'terrarium', maxzoom: 13, worker: true });
dem.setupMaplibre(maplibregl as never);

const OSM = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

async function buildStyle(): Promise<StyleSpecification> {
  let base: StyleSpecification;
  try {
    const res = await fetch('https://tiles.openfreemap.org/styles/liberty');
    if (!res.ok) throw new Error(String(res.status));
    base = (await res.json()) as StyleSpecification;
  } catch {
    // Trails still work on a plain background if the base map is down.
    base = { version: 8, sources: {}, glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf', layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eef1ea' } }] };
  }
  // Shops, one-way arrows and 3D buildings only get in the way when walking.
  const layers = base.layers.filter((l) => !/^poi_|one_way|building-3d|highway-shield|road_shield/.test(l.id));
  const line = (id: string, source: string, paint: object, extra: object = {}) =>
    ({ id, type: 'line', source, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint, ...extra }) as LayerSpecification;
  const grow = (a: number, b: number): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], 11, a, 16, b];
  /** Tracks are drawn thinner than trails. */
  const perTrack = (track: [number, number], trail: [number, number]): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'],
    11, ['case', ['==', ['get', 'level'], 'track'], track[0], trail[0]], 16, ['case', ['==', ['get', 'level'], 'track'], track[1], trail[1]]];
  const empty = { type: 'geojson' as const, data: { type: 'FeatureCollection' as const, features: [] } };

  const terrain: LayerSpecification[] = [
    { id: 'hills', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.35, 'hillshade-shadow-color': '#3b4a42' } },
    { id: 'contours', type: 'line', source: 'contours', 'source-layer': 'contours', paint: { 'line-color': '#8a6d4b', 'line-opacity': 0.45, 'line-width': ['match', ['get', 'level'], 1, 1.1, 0.5] } },
  ];
  const ours: LayerSpecification[] = [
    { id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' } },
    // Zoomed out: longer trails only. Zoomed in: everything.
    line('wide-routes-casing', 'wide-routes', { 'line-color': '#fff', 'line-width': 4, 'line-opacity': 0.8 }, { maxzoom: 12 }),
    line('wide-routes', 'wide-routes', { 'line-color': WIDE_ROUTE, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.2, 12, 2.2] }, { maxzoom: 12 }),
    line('wide-casing', 'wide', { 'line-color': '#fff', 'line-width': 3.2, 'line-opacity': 0.7 }, { maxzoom: 12, filter: ['!=', ['get', 'level'], '0'] }),
    line('wide', 'wide', { 'line-color': ['get', 'sac'], 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.1, 12, 1.9] }, { maxzoom: 12, filter: ['!=', ['get', 'level'], '0'] }),
    { ...line('wide-unrated', 'wide', { 'line-color': ['get', 'sac'], 'line-width': 0.9, 'line-opacity': 0.4 }, { maxzoom: 12, filter: ['==', ['get', 'level'], '0'] }), layout: { 'line-join': 'round' } } as LayerSpecification,
    line('wide-hit', 'wide', { 'line-width': 14, 'line-opacity': 0 }, { maxzoom: 12 }),
    line('trails-casing', 'trails', { 'line-color': '#fff', 'line-width': perTrack([2.2, 5], [3, 8]), 'line-opacity': 0.85 }, { minzoom: 12 }),
    line('trail-selected', 'trails', { 'line-color': '#14201a', 'line-width': grow(7, 13) }, { minzoom: 12, filter: ['==', ['get', 'id'], ''] }),
    line('trails', 'trails', { 'line-color': ['get', 'sac'], 'line-width': perTrack([1, 2.6], [1.6, 5]) }, { minzoom: 12 }),
    { ...line('trails-unrated', 'trails', { 'line-color': ['get', 'sac'], 'line-width': grow(1.5, 5), 'line-dasharray': [2.2, 1.2] }, { minzoom: 12 }), layout: { 'line-join': 'round' } } as LayerSpecification,
    line('run-glow', 'run', { 'line-color': ['get', 'colour'], 'line-width': ['*', ['+', 1, ['get', 'rank']], 5], 'line-blur': 7, 'line-opacity': 0.4 }, { layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'rank'] } }),
    line('run-selected', 'run', { 'line-color': '#14201a', 'line-width': grow(6, 12) }, { layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round' }, filter: ['==', ['get', 'id'], ''] }),
    line('run', 'run', { 'line-color': ['get', 'colour'], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, ['+', 0.8, ['*', 0.7, ['get', 'rank']]], 16, ['+', 3, ['get', 'rank']]] }, { layout: { visibility: 'none', 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'rank'] } }),
    line('run-hit', 'run', { 'line-width': 16, 'line-opacity': 0 }, { layout: { visibility: 'none' } }),
    line('walks', 'walks', { 'line-color': '#2370c8', 'line-width': ['case', ['get', 'sel'], 5, 2.5], 'line-opacity': ['case', ['get', 'sel'], 1, 0.7] }),
    line('alternates', 'alternates', { 'line-color': '#55635b', 'line-width': 4, 'line-opacity': 0.55 }),
    line('route-casing', 'route', { 'line-color': '#14201a', 'line-width': grow(8, 12) }),
    line('route', 'route', { 'line-color': '#ffd400', 'line-width': grow(5, 8) }),
    // Wider invisible line so trails are easy to tap on a phone.
    line('trails-hit', 'trails', { 'line-width': 18, 'line-opacity': 0 }, { minzoom: 12 }),
  ];
  const labels: LayerSpecification[] = [
    { id: 'contour-labels', type: 'symbol', source: 'contours', 'source-layer': 'contours', filter: ['>', ['get', 'level'], 0], minzoom: 13,
      layout: { 'symbol-placement': 'line', 'text-field': ['concat', ['get', 'ele'], ' m'], 'text-size': 11, 'text-font': FONT },
      paint: { 'text-color': '#7a5c39', 'text-halo-color': '#fff', 'text-halo-width': 1.2 } },
    { id: 'places', type: 'symbol', source: 'places', minzoom: 11,
      layout: { 'icon-image': ['concat', 'ot-', ['get', 'kind']], 'icon-size': 0.5, 'icon-allow-overlap': ['step', ['zoom'], false, 13, true], 'symbol-sort-key': ['get', 'rank'],
        'text-field': ['get', 'label'], 'text-font': FONT, 'text-size': 13, 'text-offset': [0, 0.9], 'text-anchor': 'top', 'text-optional': true, 'text-max-width': 8 },
      paint: { 'text-color': '#14201a', 'text-halo-color': '#fff', 'text-halo-width': 1.6 } },
  ];
  const at = (test: (l: LayerSpecification) => boolean) => { const i = layers.findIndex(test); return i < 0 ? layers.length : i; };
  layers.splice(at((l) => l.type === 'symbol'), 0, ...ours);
  layers.splice(at((l) => /^(tunnel|road|aeroway)/.test(l.id) || l.id === 'satellite'), 0, ...terrain);

  return {
    ...base, layers: [...layers, ...labels], projection: { type: 'globe' },
    sources: {
      ...base.sources,
      dem: { type: 'raster-dem', encoding: 'terrarium', tiles: [dem.sharedDemProtocolUrl], maxzoom: 13, tileSize: 256, attribution: 'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Mapzen</a>' },
      contours: { type: 'vector', maxzoom: 15, tiles: [dem.contourProtocolUrl({ thresholds: { 11: [200, 1000], 12: [100, 500], 14: [50, 250], 15: [20, 100] }, contourLayer: 'contours', elevationKey: 'ele', levelKey: 'level' })] },
      satellite: { type: 'raster', tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'], tileSize: 256, maxzoom: 17, attribution: 'Imagery © Esri' },
      trails: { ...empty, attribution: OSM }, places: empty, wide: empty, 'wide-routes': empty, run: empty, walks: empty, route: empty, alternates: empty,
    },
  };
}

function icon(draw: (c: CanvasRenderingContext2D) => void): ImageData {
  const c = Object.assign(document.createElement('canvas'), { width: 48, height: 48 }).getContext('2d')!;
  c.lineJoin = 'round';
  c.lineWidth = 5;
  c.strokeStyle = '#fff';
  draw(c);
  return c.getImageData(0, 0, 48, 48);
}
const shape = (fill: string, pts: number[][]) => icon((c) => {
  c.beginPath();
  pts.forEach(([x, y]) => c.lineTo(x, y));
  c.closePath();
  c.stroke();
  c.fillStyle = fill;
  c.fill();
});
const HOUSE = [[24, 6], [44, 23], [38, 23], [38, 42], [10, 42], [10, 23], [4, 23]];

export async function createMap() {
  const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') as { center: [number, number]; zoom: number } | null;
  const map = new maplibregl.Map({
    container: 'map', style: await buildStyle(), hash: true, maxZoom: 18, attributionControl: { compact: true },
    ...(saved ?? { center: [8, 38], zoom: 2.2 }),
  });
  if (import.meta.env.DEV) (window as unknown as { map: maplibregl.Map }).map = map;
  map.on('moveend', () => {
    const c = map.getCenter();
    localStorage.setItem(VIEW_KEY, JSON.stringify({ center: [c.lng, c.lat], zoom: map.getZoom() }));
  });

  let satellite = false;
  const toggle = h('button', { type: 'button', class: 'basemap', onclick: () => {
    satellite = !satellite;
    map.setLayoutProperty('satellite', 'visibility', satellite ? 'visible' : 'none');
    toggle.textContent = satellite ? 'Map' : 'Satellite';
  } }, 'Satellite');
  const group = h('div', { class: 'maplibregl-ctrl maplibregl-ctrl-group' }, toggle);
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  map.addControl({ onAdd: () => group, onRemove: () => group.remove() }, 'bottom-right');
  map.addControl(new maplibregl.GeolocateControl({ trackUserLocation: true, positionOptions: { enableHighAccuracy: true } }), 'bottom-right');
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');

  // Credits start folded behind the ⓘ button on phones, where they'd cover the map.
  if (window.innerWidth <= 760) map.once('idle', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
  await new Promise<void>((resolve) => map.once('load', () => resolve()));
  map.addImage('ot-peak', shape('#5b4632', [[24, 9], [43, 40], [5, 40]]));
  map.addImage('ot-hut', shape('#b3202a', HOUSE));
  map.addImage('ot-shelter', shape('#0f5c3f', HOUSE));
  return map;
}

export type AppMap = Awaited<ReturnType<typeof createMap>>;
export const showLayers = (map: AppMap, ids: string[], on: boolean) => ids.forEach((id) => map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'));
export const HIKE_LAYERS = ['wide-routes-casing', 'wide-routes', 'wide-casing', 'wide', 'wide-unrated', 'wide-hit', 'trails-casing', 'trail-selected', 'trails', 'trails-unrated', 'trails-hit', 'places'];
export const setData = (map: AppMap, source: string, features: GeoJSON.Feature[]) =>
  (map.getSource(source) as GeoJSONSource).setData({ type: 'FeatureCollection', features });

/** Room taken by the panel, so things we zoom to aren't hidden behind it. */
export function padding(): { top: number; right: number; bottom: number; left: number } {
  return window.innerWidth > 760 ? { top: 60, right: 80, bottom: 60, left: 450 } : { top: document.body.dataset.mode === 'find' ? 40 : 90, right: 40, bottom: Math.round(window.innerHeight * (document.body.dataset.mode === 'find' ? 0.58 : 0.52)) + 30, left: 40 };
}
/** Flies so the point lands in the middle of the uncovered part. An offset, not padding: padding
 * given to flyTo sticks to the map and would be added again by every later fit(). */
export function fly(map: AppMap, lon: number, lat: number, zoom: number) {
  const p = padding();
  map.flyTo({ center: [lon, lat], zoom, offset: [(p.left - p.right) / 2, (p.top - p.bottom) / 2], duration: 2500 });
}
export function fit(map: AppMap, coords: readonly (readonly number[])[], maxZoom = 15) {
  const b = new maplibregl.LngLatBounds();
  for (const c of coords) b.extend([c[0], c[1]]);
  map.fitBounds(b, { padding: padding(), maxZoom });
}
export { maplibregl };
