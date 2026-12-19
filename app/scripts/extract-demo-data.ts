// Pulls the trail, peak and hut data out of the original Leaflet demo (../index.html)
// into public/data/picos.json, with coordinates flipped to [lon, lat] for MapLibre.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const html = readFileSync(root + '../index.html', 'utf8');

function grab(name: string): unknown {
  const m = html.match(new RegExp(`const ${name}=(\\[.*?\\]);\\n`, 's'));
  if (!m) throw new Error(`${name} not found in demo`);
  return JSON.parse(m[1]);
}

type DemoTrail = { n: string; s: string; sf: string; uc: number; h: [string, string, string, number][]; c: [number, number][] };
const trails = (grab('TRAILS') as DemoTrail[]).map((t) => ({
  name: t.n,
  sac: t.s,
  surface: t.sf,
  contributors: t.uc,
  history: t.h,
  coords: t.c.map(([lat, lon]) => [lon, lat]),
}));
const peaks = (grab('PEAKS') as [number, number, string, number][]).map(([lat, lon, name, ele]) => ({ lon, lat, name, ele }));
const huts = (grab('HUTS') as [number, number, string, number][]).map(([lat, lon, name, ele]) => ({ lon, lat, name, ele }));

writeFileSync(root + 'public/data/picos.json', JSON.stringify({ trails, peaks, huts }));
console.log(`${trails.length} trails, ${peaks.length} peaks, ${huts.length} huts`);
