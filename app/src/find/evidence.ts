// How much do we really know about a hike? Independent signs that people walk it, what nobody
// has recorded, and what could go wrong. It never says "safe": no map can know that.
import { readCell, writeCells } from '../osm/cache.ts';
import { type Edit, fetchEdits } from '../osm/history.ts';
import { ageYears } from '../trails/trails.ts';
import { type Coord, haversineM } from '../walks/types.ts';
import type { Pt } from './area.ts';
import { type Hike, share, trailMetres } from './hikes.ts';

export type Level = 'proven' | 'some' | 'unknown';
export const LEVELS: Record<Level, { label: string; say: string }> = {
  proven: { label: 'Well proven', say: 'Several independent signs that people walk this.' },
  some: { label: 'Some evidence', say: 'Probably fine, but check the gaps below before you go.' },
  unknown: { label: 'Unknown', say: 'We know too little. Don’t go without someone local who knows it.' },
};

export interface Tracks { least: number; atDest: number; latest: number | null }
export interface Facts { tracks: Tracks | null; edits: Map<number, Edit> | null }
export interface Verdict { level: Level; known: string[]; missing: string[]; risks: string[]; points: number }

/** Counts the people behind the GPS recordings in a GPX answer. Recordings without a name could
 * all be from one person, so together they count as one. */
export function readTracks(gpx: string, thisYear = new Date().getFullYear()): { count: number; latest: number | null } {
  const people = new Set<string>();
  for (const t of gpx.split('<trk>').slice(1)) people.add(t.match(/\/user\/([^/<]+)\//)?.[1] ?? '');
  // Some devices record nonsense dates such as 1970.
  const years = [...gpx.matchAll(/<time>(\d{4})/g)].map((m) => +m[1]).filter((y) => y >= 2004 && y <= thisYear);
  return { count: people.size, latest: years.length ? years.reduce((a, b) => Math.max(a, b)) : null };
}

/** Places along the trail part of the way out, where walkers' recordings should show up. */
export function spots(h: Hike): Pt[] {
  const on: Coord[] = [];
  for (const l of h.legs) if (l.trail) for (let i = l.from; i <= Math.min(l.to, h.turn); i++) on.push(h.coords[i]);
  if (!on.length) return [h.dest];
  const d = [0];
  for (let i = 1; i < on.length; i++) d.push(d[i - 1] + haversineM(on[i - 1], on[i]));
  const at = (f: number): Pt => { const p = on[Math.max(0, d.findIndex((v) => v >= f * d[d.length - 1]))]; return [p[0], p[1]]; };
  return [at(0.35), at(0.7), at(1)];
}

// The API turns away visitors who ask for too much at once, so go four at a time and retry once.
const lanes: Promise<unknown>[] = [Promise.resolve(), Promise.resolve(), Promise.resolve(), Promise.resolve()];
let next = 0;
function queued<T>(job: () => Promise<T>): Promise<T> {
  const lane = next++ % lanes.length, run = lanes[lane].then(job, job);
  lanes[lane] = run.catch(() => undefined);
  return run;
}

async function tracksAt([lon, lat]: Pt): Promise<{ count: number; latest: number | null }> {
  const key = `tracks:${lon.toFixed(4)},${lat.toFixed(4)}`, known = await readCell<{ count: number; latest: number | null }>(key);
  if (known) return known;
  const y = 0.0006, x = y / Math.cos((lat * Math.PI) / 180);
  const ask = () => queued(() => fetch(`https://api.openstreetmap.org/api/0.6/trackpoints?bbox=${[lon - x, lat - y, lon + x, lat + y].map((v) => v.toFixed(5)).join(',')}&page=0`, { signal: AbortSignal.timeout(20_000) }));
  let r = await ask();
  if (!r.ok) { await new Promise((done) => setTimeout(done, 1500)); r = await ask(); }
  if (!r.ok) throw new Error(`OpenStreetMap answered ${r.status}`);
  const found = readTracks(await r.text());
  void writeCells(new Map([[key, found]]));
  return found;
}

/** Starts at the goal and works back, stopping as soon as a spot shows nobody. */
async function tracksOf(h: Hike): Promise<Tracks> {
  const [near, far, goal] = [...spots(h)].concat([h.dest, h.dest]).slice(0, 3), seen = [await tracksAt(goal)];
  for (const s of [near, far]) if (seen.at(-1)!.count > 0) seen.push(await tracksAt(s));
  const years = seen.map((x) => x.latest).filter((v) => v !== null);
  return { least: Math.min(...seen.map((x) => x.count)), atDest: seen[0].count, latest: years.length ? Math.max(...years) : null };
}

const waysOf = (h: Hike) => h.legs.filter((l) => l.trail && l.wayId).map((l) => l.wayId);
/** Edit facts for several hikes in as few requests as possible. */
export async function editsFor(hikes: Hike[]): Promise<Map<number, Edit> | null> {
  const ids = [...new Set(hikes.flatMap(waysOf))], out = new Map<number, Edit>();
  try {
    for (const part of await Promise.all(Array.from({ length: Math.ceil(ids.length / 300) }, (_, i) => queued(() => fetchEdits(ids.slice(i * 300, i * 300 + 300)))))) for (const [k, v] of part) out.set(k, v);
    return out;
  } catch { return null; }
}

/** Looks up what OpenStreetMap knows. Anything that fails is null, and is reported as not checked. */
export async function gather(h: Hike, edits = editsFor([h])): Promise<Facts> {
  const [t, e] = await Promise.all([tracksOf(h).catch(() => null), edits]);
  return { tracks: t, edits: e };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const POOR = /^(bad|horrible|no)$/;

/** Steepest stretch of at least 100 m of trail, as climb per metre. */
export function steepest(h: Hike): number {
  let worst = 0;
  for (let i = 0, j = 0, run = 0; j < h.coords.length - 1; j++) {
    run += haversineM(h.coords[j], h.coords[j + 1]);
    while (run - haversineM(h.coords[i], h.coords[i + 1]) >= 120) { run -= haversineM(h.coords[i], h.coords[i + 1]); i++; }
    const a = h.coords[i][2], b = h.coords[j + 1][2];
    if (run >= 120 && a !== undefined && b !== undefined) worst = Math.max(worst, Math.abs(b - a) / run);
  }
  return worst;
}

/** A rough average temperature, only good enough to say "there may be snow". */
export function roughTemperature(lat: number, ele: number, date: Date): number {
  const month = date.getMonth() + date.getDate() / 30, season = Math.cos(((month - (lat >= 0 ? 6.7 : 0.7)) / 12) * 2 * Math.PI);
  return 27.5 - 0.0075 * lat * lat + 0.2 * Math.abs(lat) * season - ele * 0.0065;
}

/** Hours of daylight. */
export function daylight(lat: number, date: Date): number {
  const day = (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 0)) / 864e5;
  const tilt = -0.4093 * Math.cos((2 * Math.PI * (day + 10)) / 365), x = -Math.tan((lat * Math.PI) / 180) * Math.tan(tilt);
  return x >= 1 ? 0 : x <= -1 ? 24 : (24 / Math.PI) * Math.acos(x);
}

/** The gaps in one short sentence: "We don’t know who walks this way or how hard it is." */
export function gaps(v: Verdict): string {
  const heads = v.missing.map((m) => m.split(':')[0]).map((m) => m[0].toLowerCase() + m.slice(1));
  const main = heads.filter((m) => !m.startsWith('what it’s like')).slice(0, 2);
  return main.length ? `We don’t know ${main.join(' or ')}.` : '';
}

export function judge(h: Hike, f: Facts, problems = 0, now = new Date()): Verdict {
  const known: string[] = [], missing: string[] = [], risks: string[] = [];
  const signed = share(h.legs, (l) => l.signed), rated = share(h.legs, (l) => l.sac !== ''), tracks = share(h.legs, (l) => l.track && !l.sac);
  const walked: string[] = [];
  let gps = 0, points = 0;

  if (!f.tracks) missing.push('Whether anyone has recorded walking it: OpenStreetMap didn’t answer.');
  else {
    const { least, atDest, latest } = f.tracks;
    gps = least >= 2 ? 2 : least >= 1 ? 1 : 0;
    if (least >= 1) walked.push(`${least === 1 ? 'At least one person has' : `At least ${least} people have`} shared a GPS track of the way there${latest ? `, the latest in ${latest}` : ''}.`);
    else missing.push(atDest >= 1 ? 'Who walks this way: people have recorded being at the end, but not on this path.' : 'Who walks this way: nobody has shared a GPS track of it.');
  }
  points += gps;
  if (gps === 2) known.push(...walked);

  if (signed >= 0.35) { points += signed >= 0.7 ? 2 : 1; known.push(signed >= 0.7 ? 'It follows signed hiking routes almost all the way.' : `Signed hiking routes cover ${pct(signed)} of the trail.`); }
  if (gps === 1) known.push(...walked);
  if (rated >= 0.7) { points++; known.push(`Mappers have rated the difficulty of ${pct(rated)} of the trail.`); }
  else if (rated + tracks < 0.9) missing.push(rated < 0.05 ? 'How hard it is: nobody has rated the difficulty. We only know how steep it is.' : `How hard ${pct(1 - rated)} of the trail is: nobody has rated it.`);

  if (!f.edits) missing.push('When the map was last checked: OpenStreetMap didn’t answer.');
  else {
    const all = trailMetres(h.legs) || 1, ways = h.legs.filter((l) => l.trail).map((l) => ({ m: l.metres, e: f.edits!.get(l.wayId) }));
    const sum = (ok: (e: Edit) => boolean) => ways.reduce((s, w) => s + (w.e && ok(w.e) ? w.m : 0), 0) / all;
    const fresh = sum((e) => e.version >= 2 && ageYears(e.edited, now) <= 4), once = sum((e) => e.version === 1), old = sum((e) => ageYears(e.edited, now) > 6);
    if (fresh >= 0.6) { points++; known.push('Mappers have updated most of it in the last 4 years.'); }
    if (old >= 0.4) missing.push(`If it’s still the same: ${pct(old)} of the trail hasn’t been checked in over 6 years.`);
    else if (once >= 0.4) missing.push(`If the path is drawn right: ${pct(once)} of the trail has only been mapped once.`);
  }
  if (h.legs.some((l) => l.trail) && !problems) missing.push('What it’s like right now: we have no live weather, closures or recent reports.');

  const poor = share(h.legs, (l) => POOR.test(l.visibility)), notes = new Set(h.legs.filter((l) => l.metres > 20 || l.notes[0] !== 'closed').flatMap((l) => l.notes)), top = Math.max(...h.coords.map((c) => c[2] ?? 0)), steep = steepest(h);
  const hardest = h.legs.filter((l) => l.metres > 30).map((l) => l.sac).sort().at(-1) ?? '';
  if (hardest >= '3') risks.push('Exposed or very rough sections (T3). A slip could be serious.');
  if (steep >= 0.45) risks.push(`Very steep in places, up to ${pct(steep)}. Slippery when wet.`);
  else if (steep >= 0.3) risks.push(`Steep in places, up to ${pct(steep)}.`);
  if (poor > 0.03) risks.push('The path is hard to see in places. Follow the map closely.');
  if (notes.has('closed')) risks.unshift('Part of it is marked as closed or private on the map.');
  if (share(h.legs, (l) => l.wayId === 0) > 0.05) risks.unshift(`${pct(share(h.legs, (l) => l.wayId === 0))} of it isn’t on any mapped path.`);
  if (notes.has('rope')) risks.push('Ropes or cables on part of it.');
  if (notes.has('ladder')) risks.push('Ladders on part of it.');
  if (notes.has('ford')) risks.push('You cross a stream without a bridge. It may be impassable after rain.');
  if (top >= 2500) risks.push(`It reaches ${Math.round(top / 50) * 50} m, high enough for altitude sickness.`);
  if (roughTemperature(h.dest[1], top, now) < 0) risks.push('There may be snow or ice at this time of year.');
  const light = daylight(h.dest[1], now);
  if (h.minutes / 60 > light - 3) risks.push(`Only about ${Math.round(light)} hours of daylight at the moment. Start early.`);
  if (h.legs.reduce((s, l) => s + (l.busy ? l.metres : 0), 0) > 500) risks.push('Part of it is on a road with traffic.');
  if (notes.has('permit')) risks.push('Part of it needs a permit.');
  else if (h.park) risks.push(`It’s in ${h.park.name}. Check fees, rules and closures.`);

  let level: Level = points >= 4 && (gps === 2 || signed >= 0.7) ? 'proven' : points >= 2 ? 'some' : 'unknown';
  if (level === 'proven' && (poor > 0.1 || problems)) level = 'some';
  if (notes.has('closed') || share(h.legs, (l) => l.wayId === 0) > 0.05) level = 'unknown';
  return { level, known, missing, risks, points };
}
