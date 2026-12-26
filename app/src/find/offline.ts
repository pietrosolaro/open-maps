// Saves the map around one hike, so it works with no signal.
import type { Pt } from './area.ts';

const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
const cacheOf = (id: string) => 'hike:' + id;

export async function startOffline(): Promise<void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  try { await navigator.serviceWorker.register('./sw.js'); } catch { /* the app works, just not offline */ }
}
export const canSaveOffline = () => 'serviceWorker' in navigator && 'caches' in window && import.meta.env.PROD;

/** Tiles covering a line, with a margin of one tile at the closest zooms. */
export function tilesAlong(line: readonly (readonly number[])[], maxZoom: number): string[] {
  const out = new Set<string>();
  for (let z = 0; z <= maxZoom; z++) {
    const n = 2 ** z, pad = z >= 12 ? 1 : 0;
    for (const [lon, lat] of line) {
      const r = (lat * Math.PI) / 180, x = Math.floor(((lon + 180) / 360) * n), y = Math.floor(((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * n);
      for (let dx = -pad; dx <= pad; dx++) for (let dy = -pad; dy <= pad; dy++) if (y + dy >= 0 && y + dy < n) out.add(`${z}/${(x + dx + n) % n}/${y + dy}`);
    }
  }
  return [...out];
}

/** Fetches everything the map needs. Throws unless all of it is really saved. */
export async function saveOffline(id: string, line: Pt[], fonts: string[], progress: (share: number) => void): Promise<void> {
  await navigator.serviceWorker.ready;
  const style = 'https://tiles.openfreemap.org/styles/liberty', planet = 'https://tiles.openfreemap.org/planet';
  const info = (await (await fetch(planet)).json()) as { tiles: string[]; maxzoom?: number };
  const looks = (await (await fetch(style)).json()) as { sprite?: string };
  const template = info.tiles[0];
  const urls: { url: string; key: string; optional?: boolean }[] = [
    ...[planet, style].map((u) => ({ url: u, key: u })),
    ...['.json', '.png', '@2x.json', '@2x.png'].flatMap((e) => (typeof looks.sprite === 'string' ? [{ url: looks.sprite + e, key: looks.sprite + e, optional: true }] : [])),
    // Letters for Latin scripts, including Vietnamese. Others are kept once they've been on screen.
    ...fonts.flatMap((f) => ['0-255', '256-511', '512-767', '768-1023', '7680-7935', '8192-8447'].map((r) => { const u = `https://tiles.openfreemap.org/fonts/${encodeURIComponent(f)}/${r}.pbf`; return { url: u, key: u, optional: true }; })),
    ...tilesAlong(line, Math.min(14, info.maxzoom ?? 14)).map((t) => { const [z, x, y] = t.split('/'); return { url: template.replace('{z}', z).replace('{x}', x).replace('{y}', y), key: `${planet}/${t}` }; }),
    ...tilesAlong(line, 13).filter((t) => +t.split('/')[0] >= 6).map((t) => ({ url: `${TERRAIN}/${t}.png`, key: `${TERRAIN}/${t}.png` })),
  ];
  // The app itself: whatever this page has loaded, in case the first visit is the only one with signal.
  const page = location.origin + location.pathname;
  for (const u of [page, ...performance.getEntriesByType('resource').map((r) => r.name.split('?')[0]).filter((u) => u.startsWith(new URL('./assets/', page).href))]) urls.push({ url: u, key: u });
  const cache = await caches.open(cacheOf(id));
  let done = 0, i = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (i < urls.length) {
      const { url, key, optional } = urls[i++];
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await cache.put(key, res);
      } catch (e) { if (!optional) { i = urls.length; throw e; } }
      progress(++done / urls.length);
    }
  }));
  void navigator.storage?.persist?.();
}
export const dropOffline = (id: string) => ('caches' in window ? caches.delete(cacheOf(id)) : Promise.resolve(false));
