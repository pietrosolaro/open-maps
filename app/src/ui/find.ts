// The main screens: ask for a hike, choose one, take friends along, and say how it was.
import { type AppMap, fit, fly, maplibregl, setData } from '../map.ts';
import { type SearchHit, searchPlaces } from '../osm/search.ts';
import { type Area, type Pt, boxAround, loadArea, reachAround } from '../find/area.ts';
import { loadTerrain } from '../find/terrain.ts';
import { type Effort, type Hike, findHikes, network, trailMetres } from '../find/hikes.ts';
import { type Facts, LEVELS, type Level, type Verdict, editsFor, gaps, gather, judge } from '../find/evidence.ts';
import { type Plan, decodeShare, encodeShare, recheck } from '../find/link.ts';
import { type Saved, idOf, removeHike, saveHike, savedHikes, toAnswer } from '../find/saved.ts';
import { type Answer, DIFFERENCES, OUTCOMES, type Outcome, type Report, problems, publish, reportsOn, subjectOf } from '../find/reports.ts';
import { canSaveOffline, dropOffline, saveOffline } from '../find/offline.ts';
import { haversineM } from '../walks/types.ts';
import { community } from './community.ts';
import { exportFit, exportGpx } from './planner.ts';
import { $, h, hours, km, niceDate } from './dom.ts';

const ASK_KEY = 'opentrails.ask';
const TIMES = [{ min: 120, label: '2 hours', near: '2-hour' }, { min: 240, label: 'Half a day', near: 'half-day' }, { min: 420, label: 'Full day', near: 'full-day' }];
const EFFORTS: { id: Effort; label: string; say: string }[] = [
  { id: 'easy', label: 'Easy', say: 'Clear paths and gentle slopes.' },
  { id: 'medium', label: 'Medium', say: 'Some steep parts. You need good shoes and some fitness.' },
  { id: 'hard', label: 'Hard', say: 'Long climbs and rough ground, for experienced hikers.' },
];
const KINDS: Record<Hike['kind'], string> = { peak: 'Peak', waterfall: 'Waterfall', cave: 'Cave', viewpoint: 'Viewpoint', hut: 'Mountain hut', lake: 'Lake', ruins: 'Historic site', temple: 'Place of worship', arch: 'Rock arch', sight: 'Sight', village: 'Village' };
const ORDER: Level[] = ['proven', 'some', 'unknown'];

interface Place { name: string; lon: number; lat: number }
interface Found { hike: Hike; facts: Facts; reports: Report[] | null; verdict: Verdict; /** Set while we're still looking up what's known. */ pending?: Promise<void> }
type View = { at: 'ask' } | { at: 'results' } | { at: 'hike'; found: Found; plan: Plan | null; invited: boolean; saved: Saved | null; listed?: boolean } | { at: 'answer'; saved: Saved; from?: View };

const goodFonts = ['Noto Sans Regular', 'Noto Sans Bold', 'Noto Sans Italic'];
const title = (x: Hike) => (/^[\d\s.,]+$/.test(x.name) ? `${KINDS[x.kind]} ${x.name}` : x.name);
const facts = (x: Hike) => `${km(x.metres)}, ${hours(x.minutes)}, ${x.up} m up`;
const startText = (x: Hike) => (x.startKind === 'parking' ? (x.startName ? `parking at ${x.startName}` : 'a car park') : x.startName ? (x.startKind === 'transit' ? `${x.startName} stop` : x.startName) : x.startKind === 'transit' ? 'a public transport stop' : 'the roadside');
const planDate = (when: string) => (when ? new Date(when).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }) : '');
const badge = (l: Level) => h('span', { class: `level ${l}` }, h('i', { 'aria-hidden': 'true' }), LEVELS[l].label);
const sign = (x: Hike, tag: 'h1' | 'b' = 'b') => h('span', { class: 'blade' }, h(tag, {}, title(x)), h('span', {}, facts(x)));

const NOTHING: Facts = { tracks: null, edits: null };
const UNCHECKED: Verdict = { level: 'unknown', known: [], missing: [], risks: [], points: 0 };

async function check(hike: Hike, when?: string, edits = editsFor([hike])): Promise<Found> {
  const [f, reports] = await Promise.all([gather(hike, edits), reportsOn(hike).catch(() => null)]);
  return { hike, facts: f, reports, verdict: judge(hike, f, problems(reports ?? []).length, when ? new Date(when) : new Date()) };
}

export function setupFind(ready: Promise<AppMap>, opts: { openTools: () => void; sheet: (s: 'half' | 'full') => void; active: () => boolean }) {
  const root = $('find'), bar = $('bar');
  const stored = JSON.parse(localStorage.getItem(ASK_KEY) ?? 'null') as { place: Place | null; minutes: number; effort: Effort } | null;
  const ask = { place: stored?.place ?? null, minutes: stored?.minutes ?? 240, effort: stored?.effort ?? ('medium' as Effort) };
  let view: View = { at: 'ask' };
  let results: Found[] = [];
  let resultNote = '';
  let run = 0;
  let touched = false;
  let marks: maplibregl.Marker[] = [];
  let areaOf: { key: string; load: Promise<{ area: Area; km: number }> } | null = null;

  for (const e of ['pointerdown', 'wheel', 'keydown']) root.addEventListener(e, () => { touched = true; }, { passive: true });

  // ---------- Map ----------

  // The screens don't wait for the map: on a slow connection you can already ask, read and choose.
  let map: AppMap | null = null;
  const later: ((m: AppMap) => void)[] = [];
  const onMap = (f: (m: AppMap) => void) => { if (map) f(map); else later.push(f); };
  void ready.then((m) => { map = m; later.splice(0).forEach((f) => f(m)); });
  const zoomTo = (coords: readonly (readonly number[])[], max: number) => onMap((m) => fit(m, coords, max));

  const line = (x: Hike): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: x.coords.map((c) => [c[0], c[1]]) } });
  const draw = (main: Hike | null, others: Hike[] = []) => onMap((m) => drawOn(m, main, others));
  function drawOn(map: AppMap, main: Hike | null, others: Hike[]) {
    marks.forEach((m) => m.remove());
    marks = [];
    setData(map, 'route', main ? [line(main)] : []);
    setData(map, 'alternates', others.map(line));
    const mark = (at: Pt, cls: string, label: string, text: string, click?: () => void) => {
      const el = h('button', { class: 'pin ' + cls, 'aria-label': label, title: label, onclick: (e: Event) => { e.stopPropagation(); click?.(); } }, text);
      marks.push(new maplibregl.Marker({ element: el }).setLngLat(at).addTo(map));
    };
    if (main) { mark(main.start, 'first', 'Start', 'S'); mark(main.dest, '', title(main), '★'); }
    others.forEach((x, i) => mark(x.dest, '', title(x), String(i + 1), () => { const f = results.find((r) => r.hike === x); if (f) open(f); }));
  }

  // ---------- Moving between screens. The phone's back button works too. ----------

  function show(next: View, push = true) {
    view = next;
    if (push) history.pushState({ find: next.at }, '');
    render();
    $('scroll').scrollTop = 0;
  }
  const back = () => history.back();
  addEventListener('popstate', () => {
    if (!opts.active() || view.at === 'ask') return;
    if (!results.length && run) run++;
    if (view.at === 'answer' && view.from) view = view.from;
    else view = view.at === 'hike' && view.listed && results.length ? { at: 'results' } : { at: 'ask' };
    render();
  });
  const open = (f: Found) => show({ at: 'hike', found: f, plan: null, invited: false, saved: savedHikes().find((s) => s.id === idOf(f.hike)) ?? null, listed: true });

  // ---------- Ask ----------

  const remember = () => localStorage.setItem(ASK_KEY, JSON.stringify(ask));

  function renderAsk() {
    draw(null);
    const input = h('input', { type: 'search', id: 'where', placeholder: 'Town, park or mountain', autocomplete: 'off', enterkeyhint: 'search', value: ask.place?.name ?? '' });
    const hits = h('ul', { class: 'hits' }), problem = h('div', { role: 'alert' });
    const say = (t: string) => problem.replaceChildren(h('p', { class: 'warnbox' }, t));
    const choose = (p: Place) => { ask.place = p; input.value = p.name; hits.replaceChildren(); problem.replaceChildren(); remember(); };
    input.oninput = () => { ask.place = null; hits.replaceChildren(); };
    /** true once there's a definite place to look around. */
    const settle = async (): Promise<boolean> => {
      if (ask.place) return true;
      const q = input.value.trim();
      if (!q) { say('Where would you like to walk? Type a place, or tap “Near me”.'); input.focus(); return false; }
      go.disabled = true;
      go.textContent = 'Looking for the place…';
      let found: SearchHit[] = [];
      try { found = await searchPlaces(q); } catch { say('Search isn’t answering. Try again in a moment.'); return false; } finally { go.disabled = false; go.textContent = 'Find hikes'; }
      if (!found.length) { say(`We couldn’t find “${q}”. Check the spelling, or try a town nearby.`); return false; }
      if (found.length === 1) { choose(found[0]); return true; }
      problem.replaceChildren();
      hits.replaceChildren(h('li', { class: 'soft' }, 'Which one?'), ...found.map((f) => h('li', {}, h('button', { type: 'button', onclick: () => { choose({ name: f.name, lon: f.lon, lat: f.lat }); void find(); } }, f.name, h('small', {}, f.detail)))));
      return false;
    };
    const go = h('button', { type: 'submit', class: 'btn main big' }, 'Find hikes');
    const near = h('button', { type: 'button', class: 'btn', onclick: () => {
      if (!navigator.geolocation) return say('This browser can’t share your location. Type a place instead.');
      near.disabled = true;
      near.textContent = 'Finding you…';
      navigator.geolocation.getCurrentPosition((p) => { near.disabled = false; near.textContent = 'Near me'; choose({ name: 'your location', lon: p.coords.longitude, lat: p.coords.latitude }); },
        () => { near.disabled = false; near.textContent = 'Near me'; say('We couldn’t get your location. Allow it in your browser, or type a place.'); }, { timeout: 15_000, maximumAge: 300_000 });
    } }, 'Near me');
    const say2 = h('p', { class: 'soft' }, EFFORTS.find((e) => e.id === ask.effort)!.say);
    const pick = <T,>(label: string, list: { value: T; label: string }[], now: () => T, set: (v: T) => void) => {
      const box = h('div', { class: 'seg pickone', role: 'group', 'aria-label': label });
      const fill = () => box.replaceChildren(...list.map((o) => h('button', { type: 'button', 'aria-pressed': String(o.value === now()), onclick: () => { set(o.value); remember(); fill(); (box.children[list.indexOf(o)] as HTMLElement).focus(); } }, o.label)));
      fill();
      return box;
    };
    const saved = savedHikes(), waiting = toAnswer(saved);
    root.replaceChildren(
      ...waiting.slice(0, 1).map((s) => h('div', { class: 'askback' }, h('b', {}, `How was ${title(s.hike)}?`), h('p', {}, 'One tap helps the next people who go.'),
        h('div', { class: 'row' }, h('button', { class: 'btn main', onclick: () => show({ at: 'answer', saved: s }) }, 'Tell us'), h('button', { class: 'btn', onclick: () => { saveHike({ ...s, plan: { ...s.plan, when: '' } }); render(); } }, 'We didn’t go')))),
      h('header', { class: 'hero' }, h('h1', {}, 'Find a good hike, and know what you’re getting into'), h('p', {}, 'Anywhere in the world. We show what’s proven, and what nobody knows.')),
      h('form', { class: 'askform', onsubmit: (e: Event) => { e.preventDefault(); void settle().then((ok) => { if (ok) void find(); }); } },
        h('label', { for: 'where' }, 'Where?'), h('div', { class: 'where' }, input, near), hits,
        h('b', {}, 'How long?'), pick('How long', TIMES.map((t) => ({ value: t.min, label: t.label })), () => ask.minutes, (v) => { ask.minutes = v; }),
        h('b', {}, 'How hard?'), pick('How hard', EFFORTS.map((e) => ({ value: e.id, label: e.label })), () => ask.effort, (v) => { ask.effort = v; say2.textContent = EFFORTS.find((e) => e.id === v)!.say; }), say2,
        problem, go),
      ...(saved.length ? [h('h2', {}, 'Your hikes'), h('ul', { class: 'list' }, saved.map((s) => h('li', {},
        h('button', { onclick: () => openSaved(s) }, h('b', {}, title(s.hike)), h('small', {}, [s.answer ? OUTCOMES[s.answer.outcome] : s.plan.when ? planDate(s.plan.when) : facts(s.hike), s.offline ? 'works offline' : ''].filter(Boolean).join(', '))),
        h('button', { class: 'x', 'aria-label': `Remove ${title(s.hike)}`, onclick: () => { if (confirm(`Remove ${title(s.hike)} from your hikes?`)) { removeHike(s.id); void dropOffline(s.id); render(); } } }, '×'))))] : []),
      h('p', { class: 'foot' }, h('button', { class: 'link', onclick: (e: Event) => { (e.currentTarget as HTMLElement).textContent = 'Opening the full map…'; opts.openTools(); } }, 'Open the full map'), h('span', { class: 'soft' }, ' to browse trails, plan your own route or see your walks.')),
    );
    bar.replaceChildren();
  }

  function openSaved(s: Saved) {
    show({ at: 'hike', found: { hike: s.hike, facts: NOTHING, reports: null, verdict: s.verdict }, plan: s.plan.when || s.plan.note ? s.plan : null, invited: false, saved: s });
  }

  // ---------- Find ----------

  const waiting = (text: string) => { root.replaceChildren(h('button', { class: 'back', onclick: back }, '‹ Change'), h('h1', {}, 'Finding hikes'), h('div', { class: 'status', role: 'status' }, h('span', { class: 'spin' }), text)); bar.replaceChildren(); };

  function areaAround(p: Place, size: number) {
    const key = `${p.lon},${p.lat},${size}`;
    if (areaOf?.key !== key) {
      const load = loadArea(boxAround([p.lon, p.lat], size)).then((area) => ({ area, km: size }));
      areaOf = { key, load };
      load.catch(() => { if (areaOf?.key === key) areaOf = null; });
    }
    return areaOf!.load;
  }

  const reaches = new Map<string, Promise<number>>();
  const reachNear = (p: Place) => { const k = `${p.lon},${p.lat}`; return reaches.get(k) ?? reaches.set(k, reachAround([p.lon, p.lat])).get(k)!; };

  async function find() {
    const p = ask.place!, mine = ++run;
    results = [];
    resultNote = '';
    show({ at: 'results' }, view.at !== 'results');
    const stillMine = () => mine === run;
    waiting(`Reading every path around ${p.name}…`);
    onMap((m) => fly(m, p.lon, p.lat, 11.5));
    try {
      let hikes: Hike[] = [];
      const near = await reachNear(p);
      for (const size of [near, 20]) {
        const [{ area }, terrain] = await Promise.all([areaAround(p, size), loadTerrain(boxAround([p.lon, p.lat], size))]);
        if (!stillMine()) return;
        waiting(size === near ? 'Putting round trips together…' : `Few hikes close by, so we’re looking within ${size} km…`);
        await new Promise((r) => setTimeout(r, 30));
        const net = network(area, terrain), centre: Pt = [p.lon, p.lat];
        hikes = await findHikes(area, net, terrain, ask, centre);
        if (!stillMine()) return;
        if (hikes.length < 2 && size === 20) {
          // Nothing fits exactly: offer the closest thing that does, and say so.
          const i = EFFORTS.findIndex((e) => e.id === ask.effort), t = TIMES.findIndex((x) => x.min === ask.minutes);
          for (const [dt, de] of [[1, 0], [-1, 0], [0, 1], [1, 1], [2, 0], [2, 1], [-2, 0]]) {
            const time = TIMES[t + dt], effort = EFFORTS[i + de];
            if (!time || !effort) continue;
            const other = await findHikes(area, net, terrain, { minutes: time.min, effort: effort.id }, centre);
            if (!stillMine()) return;
            if (other.length > hikes.length) {
              resultNote = `We found ${hikes.length ? 'only one' : 'no'} ${EFFORTS[i].label.toLowerCase()} ${TIMES[t].near} hike here, so ${hikes.length ? 'some of these are' : 'these are'} ${effort.label.toLowerCase()} ${time.near} ones.`;
              const have = new Set(hikes.map((x) => x.key));
              hikes = [...hikes, ...other.filter((x) => !have.has(x.key))];
              break;
            }
          }
        }
        if (hikes.length >= 3) break;
      }
      if (hikes.length) {
        // Show the hikes now, and fill in what's known about each as it arrives.
        const top = hikes.slice(0, 5), edits = editsFor(top);
        touched = false;
        results = top.map((x) => {
          const f: Found = { hike: x, facts: NOTHING, reports: null, verdict: UNCHECKED };
          f.pending = check(x, undefined, edits).then((done) => { Object.assign(f, done, { pending: undefined }); if (stillMine() && view.at === 'results') fillCard(f); });
          return f;
        });
        void Promise.all(results.map((f) => f.pending)).then(() => {
          // Best proven first, unless someone is already reading: then nothing should move.
          if (!stillMine() || touched || view.at !== 'results') return;
          results = results.map((f, i) => ({ f, i })).sort((x, y) => ORDER.indexOf(x.f.verdict.level) - ORDER.indexOf(y.f.verdict.level) || x.i - y.i).map((x) => x.f);
          renderResults();
        });
      }
      if (view.at === 'results') render();
    } catch {
      if (!stillMine()) return;
      root.replaceChildren(h('button', { class: 'back', onclick: back }, '‹ Change'), h('h1', {}, 'We couldn’t load this area'),
        h('p', { class: 'warnbox' }, navigator.onLine ? 'The free map database didn’t answer in time.' : 'You seem to be offline.'), h('button', { class: 'btn main', style: 'margin-top:14px', onclick: () => void find() }, 'Try again'));
    }
  }

  // ---------- Choose ----------

  function renderResults() {
    draw(null, results.map((r) => r.hike));
    if (results.length) zoomTo(results.flatMap((r) => r.hike.coords), 14);
    const name = ask.place?.name ?? '';
    root.replaceChildren(
      h('button', { class: 'back', onclick: back }, '‹ Change'),
      h('h1', {}, results.length ? `${results.length} ${results.length === 1 ? 'hike' : 'hikes'} near ${name}` : `No hikes found near ${name}`),
      h('p', { class: results.length ? 'soft' : '', id: 'summary', role: 'status' }, summary()),
      ...(resultNote ? [h('p', { class: 'warnbox' }, resultNote)] : []),
      h('ol', { class: 'guidepost' }, results.map((r) => h('li', {}, h('button', { 'data-key': r.hike.key, onclick: () => open(r), onpointerenter: () => draw(r.hike, []), onpointerleave: () => { if (view.at === 'results') draw(null, results.map((x) => x.hike)); } },
        sign(r.hike), h('span', { class: 'under' }, under(r)))))),
    );
    bar.replaceChildren();
  }

  function summary(): string {
    if (!results.length) return 'OpenStreetMap doesn’t have enough paths here for a round trip like this. That doesn’t mean there aren’t any. Try a different length, or a place nearby.';
    if (results.some((r) => r.pending)) return 'Checking what’s known about each one…';
    const has = (l: Level) => results.some((r) => r.verdict.level === l);
    return has('proven') ? 'Best-known first.' : has('some') ? 'None of these is well proven. Read what’s missing before you pick.' : 'We don’t know enough about any of these. Use them as ideas, and ask someone local.';
  }

  const under = (r: Found) => {
    const where = `${KINDS[r.hike.kind]}, ${r.hike.loop ? 'loop' : 'there and back'} from ${startText(r.hike)}.`;
    if (r.pending) return [h('span', { class: 'level' }, h('span', { class: 'spin' }), 'Checking…'), h('span', {}, where)];
    return [badge(r.verdict.level), h('span', {}, `${where} ${problems(r.reports ?? []).length ? 'A hiker reported a problem.' : r.verdict.level === 'proven' ? r.verdict.known[0] : gaps(r.verdict)}`)];
  };

  function fillCard(r: Found) {
    root.querySelector(`[data-key="${CSS.escape(r.hike.key)}"] .under`)?.replaceChildren(...under(r));
    $('summary').textContent = summary();
  }

  // ---------- One hike ----------

  function profile(x: Hike) {
    const pts = x.coords.filter((c) => c[2] !== undefined);
    if (pts.length < 2) return h('p', { class: 'soft' }, 'No height data here.');
    const d = [0];
    for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + haversineM(pts[i - 1], pts[i]));
    const es = pts.map((c) => c[2]!), lo = Math.min(...es), hi = Math.max(...es), total = d[d.length - 1] || 1, span = Math.max(hi - lo, 60);
    const path = pts.map((_, i) => `${((d[i] / total) * 360).toFixed(1)} ${(92 - ((es[i] - lo) / span) * 82).toFixed(1)}`).join('L');
    const box = h('div', { class: 'profile' }), NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 360 100', preserveAspectRatio: 'none', role: 'img', 'aria-label': `Height profile from ${lo} to ${hi} metres` })) svg.setAttribute(k, v);
    for (const [dd, a] of [[`M0 100L${path}L360 100Z`, { fill: '#dfe8e1' }], [`M${path}`, { fill: 'none', stroke: '#0f5c3f', 'stroke-width': '2.2', 'vector-effect': 'non-scaling-stroke' }]] as const) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', dd); for (const [k, v] of Object.entries(a)) p.setAttribute(k, v); svg.append(p); }
    box.append(svg, h('output', {}, `Lowest ${lo} m, highest ${hi} m. ${x.up} m up and ${x.down} m down in total.`));
    return box;
  }

  function renderHike(v: Extract<View, { at: 'hike' }>) {
    const { hike } = v.found, x = hike;
    draw(x);
    zoomTo(x.coords, 15.5);
    const verdictBox = h('div', {});
    const list = (cls: string, items: string[]) => h('ul', { class: 'said ' + cls }, items.map((t) => h('li', {}, t)));
    const fill = (f: Found, note = '') => {
      const { verdict: w } = f, bad = problems(f.reports ?? []), good = (f.reports ?? []).filter((r) => !bad.includes(r)).slice(0, 3);
      const report = (r: Report) => h('li', {}, h('b', {}, `${OUTCOMES[r.outcome]}, ${niceDate(r.date)}`), r.text ? h('span', {}, ` ${r.text}`) : null);
      verdictBox.replaceChildren(
        h('div', { class: `verdict ${w.level}` }, badge(w.level), h('p', {}, LEVELS[w.level].say), note ? h('small', {}, note) : null),
        ...(bad.length ? [h('h2', {}, 'Hikers reported problems'), h('ul', { class: 'said risk' }, bad.map(report))] : []),
        ...(w.risks.length ? [h('h2', {}, 'What could go wrong'), list('risk', w.risks)] : []),
        ...(w.missing.length ? [h('h2', {}, 'What we don’t know'), list('gap', w.missing)] : []),
        ...(w.known.length || good.length ? [h('h2', {}, 'What we know'), h('ul', { class: 'said know' }, w.known.map((t) => h('li', {}, t)), good.map(report))] : []),
      );
    };
    const checking = () => verdictBox.replaceChildren(h('div', { class: 'status', role: 'status' }, h('span', { class: 'spin' }), 'Checking what’s known about this hike…'));

    const reopened = v.saved && !v.found.facts.edits && !v.found.facts.tracks;
    if (v.found.pending) { checking(); void v.found.pending.then(() => { if (view === v) fill(v.found); }); }
    else if (x.legs.length && !reopened) fill(v.found);
    else {
      if (v.saved) fill(v.found, `Checked on ${niceDate(v.saved.savedAt)}.`); else checking();
      if (navigator.onLine || !v.saved) void (async () => {
        try {
          const full = x.legs.length ? x : await recheck(x), f = await check(full, v.plan?.when);
          if (view !== v) return;
          v.found = f;
          if (full !== x) { render(); return; }
          fill(f, 'Checked just now.');
        } catch {
          if (view === v && !v.saved) verdictBox.replaceChildren(h('div', { class: 'warnbox' }, 'We couldn’t check this hike, so treat it as unknown. ', h('button', { class: 'link', onclick: () => render() }, 'Try again')));
        }
      })();
    }

    const ready = x.legs.length > 0, lanes = ready ? x.metres - trailMetres(x.legs) : 0;
    root.replaceChildren(
      v.invited ? h('div', { class: 'invite' }, h('b', {}, 'You’re invited on a hike'), v.plan?.when ? h('p', {}, planDate(v.plan.when)) : null, v.plan?.note ? h('p', {}, `Note from the person who sent this: “${v.plan.note}”`) : null)
        : h('button', { class: 'back', onclick: back }, v.listed ? '‹ All hikes' : '‹ Back'),
      ready ? sign(x, 'h1') : h('span', { class: 'blade' }, h('h1', {}, title(x)), h('span', {}, km(x.metres))),
      h('p', { class: 'lead' }, `${x.local ? `${x.local}. ` : ''}${KINDS[x.kind]}, ${x.loop ? 'loop' : 'there and back'} from ${startText(x)}.${lanes > 300 ? ` ${km(lanes)} is on lanes or roads.` : ''} Time without breaks.`),
      ...(!v.invited && v.plan?.when ? [h('p', { class: 'note' }, h('b', {}, `Planned for ${planDate(v.plan.when)}`))] : []),
      verdictBox,
      h('h2', {}, 'Getting there'),
      h('p', {}, `The hike starts at ${startText(x)}. `, h('a', { class: 'link', target: '_blank', rel: 'noopener', href: `https://www.google.com/maps/dir/?api=1&destination=${x.start[1].toFixed(5)},${x.start[0].toFixed(5)}` }, 'Directions to the start')),
      ...(x.park?.website ? [h('p', {}, h('a', { class: 'link', target: '_blank', rel: 'noopener', href: x.park.website }, `Official site of ${x.park.name}`))] : []),
      ...(ready ? [h('h2', {}, 'Height'), profile(x)] : []),
      community(subjectOf(x), 400),
      ...(ready ? [h('h2', {}, 'Use it on a watch'), h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => exportGpx(title(x), x.coords) }, 'GPX file'), h('button', { class: 'btn', onclick: () => void exportFit(title(x), x.coords, x) }, 'FIT file')),
        h('p', { class: 'soft note' }, 'FIT is for Garmin, Wahoo and COROS. GPX works nearly everywhere.')] : []),
    );
    renderBar(v);
  }

  /** Keeps a hike here, with its map when the browser allows it. */
  async function keep(v: Extract<View, { at: 'hike' }>, plan: Plan, progress: (t: string) => void): Promise<Saved> {
    await v.found.pending;
    const { hike, verdict } = v.found, id = idOf(hike), old = savedHikes().find((s) => s.id === id);
    const s: Saved = { id, hike, verdict, plan, savedAt: new Date().toISOString(), offline: old?.offline ?? false, answer: null };
    saveHike(s);
    if (canSaveOffline() && !s.offline) {
      await saveOffline(id, hike.coords.map((c) => [c[0], c[1]]), goodFonts, (p) => progress(`Saving the map, ${Math.round(p * 100)}%`));
      s.offline = true;
      saveHike(s);
    }
    return s;
  }

  function renderBar(v: Extract<View, { at: 'hike' }>, said = '') {
    const note = h('p', { class: 'soft', role: 'status' }, said), ready = v.found.hike.legs.length > 0;
    const save = async (plan: Plan, after: string) => {
      for (const b of bar.querySelectorAll('button')) b.disabled = true;
      try {
        v.saved = await keep(v, plan, (t) => { note.textContent = t; });
        if (view === v) renderBar(v, v.saved.offline ? after : 'Saved. The offline map only works on the live site.');
      } catch {
        v.saved = savedHikes().find((s) => s.id === idOf(v.found.hike)) ?? null;
        if (view === v) renderBar(v, v.saved ? 'The hike is saved, but its map isn’t. Try again with a better connection.' : 'This browser is out of space. Remove an old hike and try again.');
      }
    };
    const plan = v.plan ?? { when: '', note: '' };
    const main = v.invited && !v.saved ? h('button', { class: 'btn main', disabled: !ready, onclick: () => void save(plan, 'You’re in. This hike now works with no signal.') }, 'I’m in')
      : h('button', { class: 'btn main', disabled: !ready, onclick: () => invite(v) }, 'Invite friends');
    const second = v.saved ? h('button', { class: 'btn', onclick: () => show({ at: 'answer', saved: v.saved!, from: v }) }, v.saved.answer ? 'Change your answer' : 'I’ve done it')
      : v.invited ? h('button', { class: 'btn', onclick: () => { history.replaceState(null, ''); show({ at: 'ask' }, false); } }, 'Find another hike')
        : h('button', { class: 'btn', disabled: !ready, onclick: () => void save(plan, 'Saved. This hike now works with no signal.') }, 'Save offline');
    bar.replaceChildren(...(v.saved && !v.saved.offline && canSaveOffline() ? [h('button', { class: 'link', onclick: () => void save(v.saved!.plan, 'Saved. This hike now works with no signal.') }, 'Save the map for offline')] : []),
      ...(said ? [note] : [h('div', { style: 'display:contents' }, note)]), h('div', { class: 'two' }, main, second));
  }

  // ---------- Invite ----------

  function invite(v: Extract<View, { at: 'hike' }>) {
    const soon = new Date(Date.now() + 864e5), local = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const when = h('input', { type: 'datetime-local', value: v.plan?.when || `${local(soon)}T08:00` });
    const note = h('textarea', { rows: 2, maxlength: 300, placeholder: 'Where to meet, what to bring' }, v.plan?.note ?? '');
    const status = h('p', { class: 'soft', role: 'status' });
    const make = () => {
      const plan: Plan = { when: when.value.slice(0, 16), note: note.value.trim() };
      v.plan = plan;
      const url = `${location.origin}${location.pathname}#hike=${encodeShare({ hike: v.found.hike, plan })}`;
      void keep(v, plan, () => {}).then((s) => { v.saved = s; if (view === v) renderBar(v, 'Saved to your hikes.'); }, () => {});
      return { url, text: `${title(v.found.hike)}: ${facts(v.found.hike)}${plan.when ? `, ${planDate(plan.when)}` : ''}` };
    };
    const copy = async () => {
      const { url } = make();
      try { await navigator.clipboard.writeText(url); status.textContent = 'Link copied. Paste it in your group chat.'; }
      catch { status.replaceChildren('Copy this link:', h('textarea', { rows: 3, readonly: true, onfocus: (e: Event) => (e.target as HTMLTextAreaElement).select() }, url)); }
    };
    const box = h('dialog', { class: 'guide', 'aria-label': 'Invite friends', onclose: () => box.remove(), onclick: (e: Event) => { if (e.target === box) box.close(); } }, h('div', {},
      h('div', { class: 'guidehead' }, h('h1', {}, 'Invite friends'), h('button', { class: 'x', 'aria-label': 'Close', onclick: () => box.close() }, '×')),
      h('p', {}, 'They open the link and see the whole plan, with the same warnings. No account or app needed.'),
      h('label', { class: 'ask' }, h('b', {}, 'When?'), when), h('label', { class: 'ask' }, h('b', {}, 'A note'), note),
      h('div', { class: 'row', style: 'margin-top:16px' },
        'share' in navigator ? h('button', { class: 'btn main', onclick: () => { const { url, text } = make(); navigator.share({ title: 'Come on a hike', text, url }).then(() => box.close(), () => {}); } }, 'Send link') : null,
        h('button', { class: 'share' in navigator ? 'btn' : 'btn main', onclick: () => void copy() }, 'Copy link')),
      status, h('p', { class: 'soft note' }, 'Anyone with the link can read the date and note.')));
    document.body.append(box);
    box.showModal();
  }

  // ---------- Was it like we said? ----------

  function renderAnswer({ saved }: Extract<View, { at: 'answer' }>) {
    draw(saved.hike);
    bar.replaceChildren();
    let outcome: Outcome | null = saved.answer?.outcome ?? null;
    const what = new Set(saved.answer?.what ?? []);
    const words = h('textarea', { rows: 3, maxlength: 600, placeholder: 'For example: bridge washed out after the second farm' }, saved.answer?.note ?? '');
    const today = new Date(), iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const date = h('input', { type: 'date', max: iso, value: saved.answer?.date ?? (saved.plan.when && saved.plan.when.slice(0, 10) <= iso ? saved.plan.when.slice(0, 10) : iso) });
    const rest = h('div', {}), choices = h('div', { class: 'outcomes' });
    const say: Record<Outcome, string> = { yes: 'Yes, as you said', different: 'Not quite', turned: 'We turned back' };
    const drawAll = () => {
      choices.replaceChildren(...(Object.keys(say) as Outcome[]).map((k) => h('button', { 'aria-pressed': String(outcome === k), onclick: () => { outcome = k; drawAll(); } }, say[k])));
      if (!outcome) return rest.replaceChildren();
      const chips = h('div', { class: 'chips' }, DIFFERENCES.map((d) => h('button', { 'aria-pressed': String(what.has(d)), onclick: (e: Event) => { if (what.has(d)) what.delete(d); else what.add(d); (e.currentTarget as HTMLElement).setAttribute('aria-pressed', String(what.has(d))); } }, d)));
      const problem = h('div', { role: 'alert' });
      const finish = async (tell: boolean, b: HTMLButtonElement) => {
        const a: Answer = { outcome: outcome!, what: outcome === 'yes' ? [] : [...what], note: words.value.trim(), date: date.value || iso, published: saved.answer?.published ?? false };
        const all = [...rest.querySelectorAll<HTMLButtonElement>('.send')], label = b.textContent;
        all.forEach((x) => { x.disabled = true; });
        if (tell) {
          b.textContent = 'Publishing…';
          try { await publish(saved.hike, a); a.published = true; }
          catch { problem.replaceChildren(h('div', { class: 'warnbox' }, 'It didn’t go through. Your answer is still here, so you can try again.')); all.forEach((x) => { x.disabled = false; }); b.textContent = label; return; }
        }
        saveHike({ ...saved, answer: a });
        root.replaceChildren(h('h1', {}, tell ? 'Thank you. The next hikers will see this.' : 'Saved in this browser'), h('p', { class: 'lead' }, a.outcome === 'turned' ? 'Turning back is often the right call, and it’s the most useful thing you can tell others.' : tell ? 'It shows up for anyone who opens this hike.' : 'Only you can see it.'),
          h('button', { class: 'btn main big', onclick: () => { history.replaceState(null, ''); show({ at: 'ask' }, false); } }, 'Find the next hike'));
      };
      rest.replaceChildren(
        ...(outcome === 'yes' ? [] : [h('b', {}, 'What was different?'), chips]),
        h('label', { class: 'ask' }, h('b', {}, 'Anything the next hikers should know?'), words),
        h('label', { class: 'ask' }, h('b', {}, 'When did you walk it?'), date), problem,
        h('div', { class: 'row', style: 'margin-top:16px' }, h('button', { class: 'btn main send', onclick: (e: Event) => void finish(true, e.currentTarget as HTMLButtonElement) }, 'Tell the next hikers'), h('button', { class: 'btn send', onclick: (e: Event) => void finish(false, e.currentTarget as HTMLButtonElement) }, 'Keep it to myself')),
        h('p', { class: 'soft note' }, 'Telling others makes this public on Mangrove, an open review service, without your name. Any app can use it. Don’t include anything private.'));
    };
    drawAll();
    root.replaceChildren(h('button', { class: 'back', onclick: back }, '‹ Back'), h('p', { class: 'soft' }, title(saved.hike)), h('h1', {}, 'Was it like we said?'), choices, rest);
  }

  function render() {
    if (!opts.active()) return;
    if (view.at === 'ask') renderAsk();
    else if (view.at === 'results') renderResults();
    else if (view.at === 'hike') renderHike(view);
    else renderAnswer(view);
    document.body.dataset.view = view.at;
    opts.sheet(view.at === 'ask' || view.at === 'answer' ? 'full' : 'half');
  }

  return {
    render,
    clear: () => { draw(null); bar.replaceChildren(); },
    /** Opens a hike someone sent. false when the link is damaged. */
    openLink(code: string): boolean {
      const s = decodeShare(code);
      if (!s) return false;
      show({ at: 'hike', found: { hike: s.hike, facts: NOTHING, reports: null, verdict: UNCHECKED }, plan: s.plan, invited: true, saved: null }, false);
      return true;
    },
  };
}
