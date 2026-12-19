// Pulls the trail, peak and hut data out of the original Leaflet demo (../anillo-picos-demo.html)
// into public/data/picos.json, with coordinates flipped to [lon, lat] for MapLibre.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(root + '../anillo-picos-demo.html', 'utf8');

function grab(name: string): unknown {
  const m = html.match(new RegExp(`const ${name}=(\\[.*?\\]);\\n`, 's'));
  if (!m) throw new Error(`${name} not found in demo`);
  return JSON.parse(m[1]);
}

type DemoTrail = { n: string; s: string; sf: string; uc: number; h: [string, string, string, number][]; c: [number, number][] };
// The demo has no OSM way ids, so trails get a stable id from their geometry. Replace with
// OSM way ids once trails are loaded from OSM directly.
const trailId = (c: [number, number][]) => createHash('sha1').update(JSON.stringify([c[0], c[c.length - 1], c.length])).digest('hex').slice(0, 10);
const trails = (grab('TRAILS') as DemoTrail[]).map((t) => ({
  id: trailId(t.c),
  name: t.n,
  sac: t.s,
  surface: t.sf,
  contributors: t.uc,
  history: t.h,
  coords: t.c.map(([lat, lon]) => [lon, lat]),
}));
const peaks = (grab('PEAKS') as [number, number, string, number][]).map(([lat, lon, name, ele]) => ({ lon, lat, name, ele }));
const huts = (grab('HUTS') as [number, number, string, number][]).map(([lat, lon, name, ele]) => ({ lon, lat, name, ele }));

if (new Set(trails.map((t) => t.id)).size !== trails.length) throw new Error('trail id collision');
writeFileSync(root + 'public/data/picos.json', JSON.stringify({ trails, peaks, huts }));
console.log(`${trails.length} trails, ${peaks.length} peaks, ${huts.length} huts`);
