// Plan: tap points on the map, get a route within your difficulty limit, check it, export it.
import { type AppMap, fit, maplibregl, setData } from '../map.ts';
import { type Point, type Route, planRoutes, summarise } from '../route/plan.ts';
import { deleteRoute, saveRoute, savedRoutes } from '../route/saved.ts';
import { toGpx } from '../export/gpx.ts';
import { type Place, SAC, UNRATED, sacInfo, sacName } from '../trails/trails.ts';
import { type Coord, haversineM } from '../walks/types.ts';
import { histories } from '../osm/history.ts';
import { type RouteConfidence, routeConfidence } from '../trails/confidence.ts';
import { routeConfidenceBlock } from './confidence.ts';
import { guideLink } from './guide.ts';
import { $, download, h, hours, km } from './dom.ts';

const LIMIT_KEY = 'opentrails.limit';
const ROAD = '#aab4ae';

export async function exportFit(name: string, coords: Coord[], info: { up: number; down: number; minutes: number }) {
  const { toFitCourse } = await import('../export/fit.ts');
  download(name, toFitCourse(name, coords, info) as BlobPart, 'application/vnd.ant.fit');
}
export const exportGpx = (name: string, coords: Coord[]) => download(name, toGpx(name, coords), 'application/gpx+xml');

export function setupPlanner(map: AppMap, opts: { active: () => boolean; placeAt: (at: maplibregl.Point) => Place | undefined }) {
  const root = $('tab-plan');
  let points: Point[] = [];
  let undo: Point[][] = [];
  let maxSac = Number(localStorage.getItem(LIMIT_KEY)) || 2;
  let routes: Route[] = [];
  let active = 0;
  let busy = false;
  let error = '';
  let name = '';
  let run = 0;
  const sure = new WeakMap<Route, RouteConfidence>();
  const trailParts = (r: Route) => (r.stretches ?? []).filter((s) => s.trail);

  /** Reads the edit history of every trail on the route, once it's on screen. */
  async function check(r: Route | undefined) {
    if (!r || sure.has(r)) return;
    const parts = trailParts(r);
    if (!parts.length) return;
    const found = await histories(parts.filter((s) => s.sac).map((s) => s.wayId), () => routes[active] === r);
    if (routes[active] !== r) return;
    sure.set(r, routeConfidence(parts.map((s) => ({ metres: s.metres, rated: s.sac !== '', history: found.get(s.wayId) ?? null }))));
    render();
  }
  /** Names of points that sit on a hut or peak, by position. */
  let names: Record<string, string> = {};
  const nameOf = (p: Point) => names[p.join()];
  let markers: maplibregl.Marker[] = [];
  const here = new maplibregl.Marker({ element: h('div', { class: 'here' }) });

  function setPoints(next: Point[], remember = true) {
    if (remember) undo.push(points);
    points = next;
    drawMarkers();
    void plan();
  }

  function drawMarkers() {
    markers.forEach((m) => m.remove());
    markers = points.map((p, i) => {
      const el = h('div', { class: 'pin' + (i ? '' : ' first') }, i + 1);
      const m = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(p).addTo(map);
      m.on('dragend', () => { const l = m.getLngLat(); setPoints(points.map((q, j) => (j === i ? [l.lng, l.lat] : q))); });
      return m;
    });
  }

  function drawRoute() {
    const line = (r: Route): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: r.coords.map((c) => [c[0], c[1]]) } });
    setData(map, 'route', routes[active] ? [line(routes[active])] : []);
    setData(map, 'alternates', routes.filter((_, i) => i !== active).map(line));
    here.remove();
  }

  async function plan(zoom = false) {
    const mine = ++run;
    routes = [];
    active = 0;
    error = '';
    busy = points.length > 1;
    drawRoute();
    render();
    if (!busy) return;
    await new Promise((r) => setTimeout(r, 400)); // wait for more taps before asking the server
    if (mine !== run) return;
    try {
      const got = await planRoutes(points, maxSac);
      if (mine !== run) return;
      routes = got;
    } catch (e) {
      if (mine !== run) return;
      error = (e as Error).name === 'TimeoutError' ? 'The free route server took too long. Try again.' : (e as Error).name === 'TypeError' ? 'Can’t reach the route server. Check your connection.' : (e as Error).message;
    }
    busy = false;
    drawRoute();
    if (zoom && routes[0]) fit(map, routes[0].coords);
    render();
    void check(routes[0]);
  }

  function profile(r: Route) {
    if (r.coords.some((c) => c[2] === undefined)) return h('p', { class: 'soft' }, 'No height data for this route.');
    const d = [0];
    for (let i = 1; i < r.coords.length; i++) d.push(d[i - 1] + haversineM(r.coords[i - 1], r.coords[i]));
    const total = d[d.length - 1] || 1, W = 360, H = 120;
    const eles = r.coords.map((c) => c[2]!);
    const lo = Math.min(...eles), hi = Math.max(...eles), pad = Math.max(20, (hi - lo) * 0.12);
    const x = (i: number) => (d[i] / total) * W, y = (e: number) => H - 4 - ((e - lo + pad * 0.4) / (hi - lo + pad)) * (H - 22);
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Height profile from ${Math.round(lo)} to ${Math.round(hi)} metres`);
    const path = (dd: string, attrs: Record<string, string>) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', dd); for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v); svg.append(p); };
    const seg = (a: number, b: number) => r.coords.slice(a, b + 1).map((_, k) => `${x(a + k).toFixed(1)} ${y(eles[a + k]).toFixed(1)}`).join('L');
    for (const s of r.stretches ?? [{ from: 0, to: r.coords.length - 1, sac: '', trail: false }])
      if (s.to > s.from) path(`M${x(s.from).toFixed(1)} ${H}L${seg(s.from, s.to)}L${x(s.to).toFixed(1)} ${H}Z`, { fill: s.sac || s.trail ? sacInfo(s.sac).colour : ROAD, 'fill-opacity': '.8', 'shape-rendering': 'crispEdges' });
    path('M' + seg(0, r.coords.length - 1), { fill: 'none', stroke: '#14201a', 'stroke-width': '1.6', 'vector-effect': 'non-scaling-stroke' });
    const idle = `Lowest ${Math.round(lo)} m, highest ${Math.round(hi)} m`;
    const out = h('output', {}, idle);
    const move = (e: PointerEvent) => {
      const b = svg.getBoundingClientRect(), at = Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) * total;
      let i = d.findIndex((v) => v >= at);
      if (i < 0) i = d.length - 1;
      here.setLngLat([r.coords[i][0], r.coords[i][1]]).addTo(map);
      const s = r.stretches?.find((q) => i >= q.from && i <= q.to);
      out.textContent = `${km(d[i])}: ${Math.round(eles[i])} m${s ? ', ' + (s.sac || s.trail ? sacName(s.sac) : 'road or easy track') : ''}`;
    };
    return h('div', { class: 'profile', onpointermove: move, onpointerdown: move, onpointerleave: () => { here.remove(); out.textContent = idle; } }, svg, out);
  }

  /** What matters most, shown first: how far, how long, and anything to worry about. */
  function headline(r: Route) {
    const s = summarise(r), c = sure.get(r);
    const warn = (t: string) => h('div', { class: 'warnbox' }, t);
    const trusts = routes.map((x) => summarise(x)?.trusted ?? -1);
    const most = Math.max(...trusts);
    return [
      h('div', { class: 'sign' }, h('b', {}, `${km(r.metres)}, ${hours(r.minutes)}`), h('span', {}, `${r.up} m up, ${r.down} m down`)),
      c?.level ? h('p', { style: 'margin-top:10px' }, h('b', {}, `${c.level} confidence, ${c.score}/10`), c.fewest ? `. The least-checked part has ${c.fewest.people === 1 ? 'one mapper' : `${c.fewest.people} mappers`} behind its rating.` : '.') : null,
      routes.length > 1 ? h('div', { class: 'seg alts' }, routes.map((x, i) => h('button', { 'aria-pressed': String(i === active), onclick: () => { active = i; drawRoute(); render(); void check(routes[i]); } },
        `${km(x.metres)}`, h('small', {}, trusts[i] === most && trusts.filter((t) => t === most).length === 1 ? 'Best checked' : `${x.up} m up`)))) : null,
      r.missed.map((m) => warn(`Point ${m.index + 1} is ${km(m.metres)} from the nearest part of this route. There may be no mapped path to it, or only trails harder than T${maxSac}.`)),
      s && s.hardest > String(maxSac) ? warn(`Part of this route was recently re-rated T${s.hardest}, above your limit.`) : null,
      s && s.unratedMetres > 50 ? warn(`${km(s.unratedMetres)} of trail has no difficulty rating. It may be harder than your T${maxSac} limit.`) : null,
      s ? null : warn('Couldn’t check the difficulty of each stretch. Look at the trails on the map before you go.'),
    ];
  }

  function details(r: Route) {
    const s = summarise(r);
    const title = name || `Route ${km(r.metres)}`;
    const order = ['road', '1', '2', '3', '4', '5', '6', ''];
    return [
      trailParts(r).length ? [h('h2', {}, 'How sure is this?'), sure.has(r) ? routeConfidenceBlock(sure.get(r)!, (at) => fit(map, at.flatMap((i) => { const p = trailParts(r)[i]; return r.coords.slice(p.from, p.to + 1); }), 16))
        : h('div', { class: 'status' }, h('span', { class: 'spin' }), 'Reading the edit history of each trail…')] : null,
      h('h2', {}, 'Height'), profile(r),
      s ? [
        h('h2', {}, 'Difficulty'),
        h('ul', { class: 'bars' }, order.filter((k) => s.bySac[k]).map((k) => h('li', {},
          h('span', {}, k === 'road' ? 'Roads and easy tracks' : k ? `T${k} ${SAC[k].label}` : UNRATED.label), h('span', { class: 'soft' }, km(s.bySac[k])),
          h('div', {}, h('div', { c: k === 'road' ? ROAD : sacInfo(k).colour, style: `width:${(s.bySac[k] / r.metres) * 100}%` }))))),
      ] : null,
      h('h2', {}, 'Take it with you'),
      h('div', { class: 'row' },
        h('button', { class: 'btn main', onclick: () => exportGpx(title, r.coords) }, 'Download GPX'),
        h('button', { class: 'btn main', onclick: () => void exportFit(title, r.coords, r) }, 'Download FIT'),
        h('button', { class: 'btn', onclick: () => {
          const n = prompt('Name this route', title);
          if (!n?.trim()) return;
          name = n.trim();
          saveRoute(name, points, Object.fromEntries(points.filter(nameOf).map((p) => [p.join(), nameOf(p)])), maxSac, r);
          render();
        } }, 'Save')),
      h('p', { class: 'soft note' }, 'FIT is for Garmin, Wahoo and COROS watches. GPX works nearly everywhere. Time excludes breaks. Check conditions locally before you go.'),
    ];
  }

  function render() {
    const saved = savedRoutes();
    const loops = points.length > 1 && haversineM(points[0], points[points.length - 1]) < 30;
    const content = [
      busy ? h('div', { class: 'status', role: 'status' }, h('span', { class: 'spin' }), 'Finding the best route…') : null,
      error ? h('div', { class: 'warnbox', role: 'alert' }, error, ' ', h('button', { class: 'link', onclick: () => void plan() }, 'Try again')) : null,
      routes[active] ? headline(routes[active]) : null,
      h('h2', {}, 'Hardest trail you’re happy with'),
      h('div', { class: 'levels' }, Object.entries(SAC).map(([k, i]) => h('button', {
        c: i.colour, class: Number(k) <= maxSac ? 'in' : '', 'aria-pressed': String(Number(k) === maxSac), 'aria-label': sacName(k),
        onclick: () => { maxSac = Number(k); localStorage.setItem(LIMIT_KEY, k); void plan(); },
      }, 'T' + k))),
      h('p', { class: 'soft', style: 'margin-top:8px' }, `${sacName(String(maxSac))}: ${SAC[maxSac].desc.toLowerCase()}. `, guideLink('What do T1 to T6 mean?')),
      h('h2', {}, 'Your points'),
      points.length ? h('ul', { class: 'stops' }, points.map((p, i) => h('li', {},
        h('span', { class: 'pin' + (i ? '' : ' first') }, i + 1),
        h('span', {}, i && i === points.length - 1 && loops ? 'Back at the start' : nameOf(p) ?? (i === 0 ? 'Start' : i === points.length - 1 ? 'Finish' : 'Via'),
          i && points.length > 2 && routes[active]?.stages[i - 1] ? h('small', { class: 'soft', style: 'display:block' }, `${km(routes[active].stages[i - 1].metres)}, ${hours(routes[active].stages[i - 1].minutes)}, ${routes[active].stages[i - 1].up} m up`) : null),
        h('button', { class: 'x', 'aria-label': `Remove point ${i + 1}`, onclick: () => setPoints(points.filter((_, j) => j !== i)) }, '×')))) : null,
      points.length < 2 ? h('p', {}, points.length ? 'Now tap where you want to go.' : 'Tap the map to set your start.') : h('p', { class: 'soft' }, 'Tap the map to add more, or drag a point to move it. Tap huts to plan a trip over several days.'),
      points.length || undo.length ? h('div', { class: 'row', style: 'margin-top:10px' },
        undo.length ? h('button', { class: 'btn small', onclick: () => setPoints(undo.pop()!, false) }, 'Undo') : null,
        points.length > 1 && !loops ? h('button', { class: 'btn small', onclick: () => setPoints([...points, points[0]]) }, 'Return to start') : null,
        points.length > 1 ? h('button', { class: 'btn small', onclick: () => setPoints([...points].reverse()) }, 'Reverse') : null,
        points.length ? h('button', { class: 'btn small', onclick: () => { name = ''; setPoints([]); } }, 'Clear') : null) : null,
      routes[active] ? details(routes[active]) : null,
      saved.length ? [h('h2', {}, 'Saved routes'), h('ul', { class: 'list' }, saved.map((s) => h('li', {},
        h('button', { onclick: () => { name = s.name; maxSac = s.maxSac; undo = []; points = s.points; names = { ...names, ...s.names }; drawMarkers(); void plan(true); } }, h('b', {}, s.name), h('small', {}, `${km(s.metres)}, ${s.up} m up, ${hours(s.minutes)}`)),
        h('button', { class: 'x', 'aria-label': `Delete ${s.name}`, onclick: () => { if (confirm(`Delete “${s.name}”?`)) { deleteRoute(s.id); render(); } } }, '×'))))] : null,
    ];
    root.replaceChildren(...h('div', {}, ...(content.flat(4) as never[])).childNodes);
  }

  map.on('click', (e) => {
    if (!opts.active()) return;
    const place = opts.placeAt(e.point);
    const p: Point = place ? [place.lon, place.lat] : [e.lngLat.lng, e.lngLat.lat];
    if (place) names[p.join()] = place.name;
    setPoints([...points, p]);
  });
  render();
}
