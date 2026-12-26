// My walks: import from files or Strava, look back at them, share them to the heatmap.
import { type AppMap, fit, setData } from '../map.ts';
import type { TrailStore } from '../osm/store.ts';
import { climb, hikingMinutes } from '../route/plan.ts';
import { fetchHeatmap, setSharing, shareWalks, sharingOn, unshareAll } from '../heatmap/client.ts';
import { allWalks, deleteAllWalks, saveWalks } from '../walks/store.ts';
import { type StravaStatus, connectStrava, disconnectStrava, fetchStravaTrack, fetchStravaWalks, stravaStatus } from '../walks/strava.ts';
import { matchTrails } from '../heatmap/contribution.ts';
import { type CellKey, cellsAlong } from '../osm/cells.ts';
import { fetchRunWays } from '../run/run.ts';
import { editingOn, signIn, signedIn } from '../osm/edit.ts';
import { type Trail, sacName } from '../trails/trails.ts';
import type { Walk } from '../walks/types.ts';
import { exportFit, exportGpx } from './planner.ts';
import { $, h, km, niceDate } from './dom.ts';

const FLAGS: Record<string, [string, boolean]> = {
  connected: ['Strava connected. Import your walks below.', false],
  denied: ['Strava access was declined.', true],
  need_activity_scope: ['Please allow access to your activities, including private ones, so your walks can be imported.', true],
  error: ['Strava login failed. Please try again.', true],
};

export async function setupWalks(map: AppMap, store: TrailStore, opts: { show: () => void; heatChanged: () => Promise<void>; openTrail: (t: Trail) => void }) {
  const root = $('tab-walks');
  let walks: Walk[] = await allWalks().catch(() => []);
  let selected: string | null = null;
  let strava: StravaStatus = { configured: false, connected: false, athlete: null };
  let heatmapOn = false; // is there a server behind this site?
  let message = '', bad = false, shareNote = '';

  const say = (text: string, isBad = false) => { message = text; bad = isBad; render(); };

  function draw() {
    setData(map, 'walks', walks.map((w) => ({ type: 'Feature', properties: { sel: w.id === selected }, geometry: { type: 'LineString', coordinates: w.coords.map((c) => [c[0], c[1]]) } })));
  }

  async function added(found: Walk[], text: (fresh: number) => string) {
    const fresh = await saveWalks(found);
    walks = await allWalks();
    draw();
    say(text(fresh), found.length === 0);
    if (heatmapOn && sharingOn() && signedIn()) void share(found);
  }

  async function importFiles(files: File[]) {
    if (!files.length) return;
    opts.show();
    say(`Reading ${files.length === 1 ? files[0].name : files.length + ' files'}…`);
    const { parseWalkFile } = await import('../walks/parse.ts');
    const found: Walk[] = [], skipped: string[] = [];
    for (const f of files) {
      const r = parseWalkFile(f.name, new Uint8Array(await f.arrayBuffer()));
      found.push(...r.walks);
      skipped.push(...r.skipped.map((s) => `${s.file}: ${s.reason}`));
    }
    await added(found, (n) => `Imported ${found.length} ${found.length === 1 ? 'walk' : 'walks'}${n < found.length ? `, ${n} new` : ''}.` +
      (skipped.length ? `\nSkipped ${skipped.length}:\n${skipped.slice(0, 5).join('\n')}${skipped.length > 5 ? '\n…' : ''}` : ''));
    if (found.length) fit(map, found.flatMap((w) => w.coords));
  }

  async function importStrava() {
    try {
      say('Fetching walks from Strava…');
      const got = await fetchStravaWalks((n) => say(`Fetching walks from Strava… ${n} so far`));
      await added(got, (n) => `${got.length} walks and runs from Strava, ${n} new.`);
    } catch (e) { say(`Strava import failed: ${(e as Error).message}`, true); }
  }

  async function open(w: Walk) {
    selected = selected === w.id ? null : w.id;
    draw();
    render();
    if (!selected) return;
    fit(map, w.coords);
    // Strava's list has simplified routes; get the real track only when someone looks at a
    // walk, because Strava's rate limit is shared by every user of the app.
    if (w.preview && w.source === 'strava_api') {
      try {
        const coords = await fetchStravaTrack(w.id);
        if (coords.length < 2) return;
        const full: Walk = { ...w, coords, preview: false };
        await saveWalks([full]);
        walks = walks.map((x) => (x.id === w.id ? full : x));
        draw();
        render();
      } catch (e) { say(`Couldn’t load the full Strava track: ${(e as Error).message}`, true); }
    }
  }

  const known = new Map<CellKey, ReturnType<typeof fetchRunWays>>();
  /** Running paths in a map square, asked for once. */
  function runWays(cell: CellKey) {
    const got = known.get(cell) ?? fetchRunWays(cell);
    known.set(cell, got);
    got.catch(() => known.delete(cell));
    return got;
  }

  async function share(list: Walk[]) {
    if (!list.length) return;
    const note = (t: string) => { shareNote = t; render(); };
    try {
      note('Matching to paths…');
      const r = await shareWalks(list, async (cells, isRun) => {
        await store.load(cells);
        return isRun ? [...new Map([...store.trails(cells), ...(await Promise.all(cells.map(runWays))).flat()].map((t) => [t.id, t])).values()] : store.trails(cells);
      }, (n) => note(`Matching to paths… ${n} done`));
      note(`Shared ${r.shared} ${r.shared === 1 ? 'activity' : 'activities'}.` + (r.countsFrom ? ` Your OpenStreetMap account is new, so they start counting on ${niceDate(r.countsFrom)}.` : '') + (r.noTrail ? ` ${r.noTrail} didn’t follow a mapped path, were too short, or have no date.` : '') + (r.fromStrava ? ` ${r.fromStrava} came through Strava sign-in and stay private; upload your Strava archive to add them.` : '') + (r.failed ? ` ${r.failed} couldn’t be matched because the map servers were busy; untick and tick again later.` : ''));
      await opts.heatChanged();
    } catch (e) { note(`Couldn’t share walks: ${(e as Error).message}`); }
  }

  async function toggleShare(on: boolean) {
    setSharing(on);
    if (on) return share(walks);
    try {
      shareNote = `Removed ${await unshareAll()} shared walks and runs.`;
      render();
      await opts.heatChanged();
    } catch (e) {
      setSharing(true);
      shareNote = `Couldn’t remove your shared walks: ${(e as Error).message}. Please try again.`;
      render();
    }
  }

  function stravaBox() {
    if (!strava.configured) return h('p', { class: 'soft' }, 'Connecting Strava isn’t switched on yet. You can import your Strava archive below.');
    if (!strava.connected) return h('button', { class: 'btn strava', onclick: connectStrava }, 'Connect with Strava');
    return [
      h('p', { class: 'soft', style: 'margin-bottom:10px' }, `Connected as ${strava.athlete || 'Strava athlete'}`),
      h('div', { class: 'row' }, h('button', { class: 'btn strava', onclick: () => void importStrava() }, 'Import walks and runs'),
        h('button', { class: 'btn', onclick: async () => { await disconnectStrava(); strava = await stravaStatus(); render(); } }, 'Disconnect')),
      h('p', { class: 'soft note' }, 'Only you see walks from Strava sign-in: Strava doesn’t let apps pool them. To add your history to the heatmap, use your Strava archive below.'),
    ];
  }

  function shareBox() {
    if (!heatmapOn) return null;
    const box = !editingOn() ? h('p', { class: 'soft' }, 'Sharing isn’t switched on yet.')
      : !signedIn() ? [h('p', { class: 'soft', style: 'margin-bottom:10px' }, 'Help others find good places to walk and run. Sign in so each person counts once.'),
        h('button', { class: 'btn', onclick: () => void signIn() }, 'Sign in with OpenStreetMap')]
        : [h('label', {}, h('input', { type: 'checkbox', id: 'share-walks', checked: sharingOn(), onchange: (e: Event) => void toggleShare((e.target as HTMLInputElement).checked) }), 'Add my walks and runs to the anonymous heatmap'),
          h('p', { class: 'soft', style: 'margin-top:6px' }, 'We store which paths you used, the week, and a rough start area and time (about 1 km and 30 minutes) to spot groups. Never your GPS track. The first and last few hundred metres are left out. Untick to delete it all.'),
          shareNote ? h('p', { class: 'note', id: 'share-status', role: 'status' }, shareNote) : null];
    return [h('h2', {}, 'Heatmap'), h('div', { class: 'share' }, box)];
  }

  /** After a walk: the trails on it that most need someone to say what they're like. */
  let toCheck: { walk: string; trails: Trail[] | null; failed?: boolean } | null = null;
  async function findToCheck(w: Walk) {
    const mine: NonNullable<typeof toCheck> = { walk: w.id, trails: null };
    toCheck = mine;
    render();
    try {
      const cells = cellsAlong(w.coords);
      await store.load(cells);
      await store.loadEdits(cells).catch(() => {});
      const near = store.trails(cells), ids = new Set(matchTrails(w.coords, near));
      mine.trails = near.filter((t) => ids.has(t.id) && !t.track).sort((a, b) => Number(!!a.sac) - Number(!!b.sac) || (a.edited || '9').localeCompare(b.edited || '9')).slice(0, 3);
    } catch { mine.failed = true; }
    if (toCheck === mine) render();
  }
  function checkBox(w: Walk) {
    if (!editingOn()) return null;
    if (toCheck?.walk !== w.id) return h('button', { class: 'btn small', onclick: () => void findToCheck(w) }, 'Improve the map');
    if (toCheck.failed) return h('p', { class: 'soft' }, 'Couldn’t load the trails for this walk. Try again later.');
    if (!toCheck.trails) return h('p', { class: 'soft' }, 'Finding the trails you walked…');
    if (!toCheck.trails.length) return h('p', { class: 'soft' }, 'This walk didn’t follow any mapped trails.');
    return h('div', { style: 'width:100%' }, h('p', { class: 'soft' }, 'These trails need your eyes most:'),
      h('ul', { class: 'list' }, toCheck.trails.map((t) => h('li', {}, h('button', { onclick: () => opts.openTrail(t) }, h('b', {}, t.name || 'Unnamed trail'), h('small', {}, `${sacName(t.sac)}${t.edited ? `, last edited ${niceDate(t.edited)}` : ''}`))))));
  }

  function walkRow(w: Walk) {
    const sel = w.id === selected;
    const info = () => { const c = climb(w.coords); return { ...c, minutes: hikingMinutes(w.distanceM, c.up, c.down) }; };
    return h('li', { class: sel ? 'sel' : '' },
      h('button', { onclick: () => void open(w) }, h('b', {}, w.name), h('small', {}, `${niceDate(w.startTime)}, ${km(w.distanceM)}${w.source.startsWith('strava') ? ', Strava' : ''}`)),
      sel ? h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => exportGpx(w.name, w.coords) }, 'Download GPX'), h('button', { class: 'btn small', onclick: () => void exportFit(w.name, w.coords, info()) }, 'Download FIT'), checkBox(w)) : null);
  }

  function render() {
    const sorted = [...walks].sort((a, b) => (b.startTime ?? '').localeCompare(a.startTime ?? ''));
    const content = [
      message ? h('p', { class: 'note' + (bad ? ' err' : ''), id: 'import-status', role: 'status', style: 'margin:0 0 16px' }, message) : null,
      h('h2', {}, 'Strava'), stravaBox(),
      h('h2', {}, 'Files'),
      h('label', { class: 'drop' }, h('input', { type: 'file', id: 'files', multiple: true, accept: '.gpx,.tcx,.fit,.gz,.zip', onchange: (e: Event) => void importFiles([...((e.target as HTMLInputElement).files ?? [])]) }),
        h('b', {}, 'Choose or drop files'), h('span', { class: 'soft' }, 'GPX, TCX or FIT from any watch, or your whole Strava archive (.zip)')),
      shareBox(),
      h('h2', {}, `Walks and runs${walks.length ? ` (${walks.length})` : ''}`),
      walks.length ? h('ul', { class: 'list' }, sorted.slice(0, 300).map(walkRow)) : h('p', { class: 'soft' }, 'Nothing here yet. Imported walks are kept in this browser only, unless you choose to share them.'),
      sorted.length > 300 ? h('p', { class: 'soft note' }, 'Showing the latest 300. All of them are on the map.') : null,
      walks.length ? h('p', { class: 'note' }, h('button', { class: 'link', id: 'clear-walks', onclick: async () => {
        if (!confirm('Delete all imported walks and runs from this browser?')) return;
        await deleteAllWalks();
        walks = [];
        selected = null;
        draw();
        say('');
      } }, 'Delete all walks from this browser')) : null,
    ];
    root.replaceChildren(...h('div', {}, ...(content.flat(4) as never[])).childNodes);
  }

  window.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    document.body.classList.remove('dragging');
    void importFiles([...(e.dataTransfer?.files ?? [])]);
  });

  draw();
  render();
  [strava, heatmapOn] = await Promise.all([stravaStatus(), fetchHeatmap().then((m) => m !== null)]);
  const flag = new URLSearchParams(location.search).get('strava');
  if (flag && FLAGS[flag]) {
    [message, bad] = FLAGS[flag];
    history.replaceState(null, '', location.pathname + location.hash);
    opts.show();
  }
  render();
}
