// Place search through OpenStreetMap's Nominatim. Its usage policy forbids search-as-you-type,
// so this runs only when the user submits.
import type { Bbox } from './cells.ts';

export interface SearchHit { name: string; detail: string; lon: number; lat: number; bbox: Bbox }

export async function searchPlaces(q: string): Promise<SearchHit[]> {
  const u = new URL('https://nominatim.openstreetmap.org/search');
  u.search = new URLSearchParams({ q, format: 'jsonv2', limit: '6', 'accept-language': navigator.language || 'en' }).toString();
  const res = await fetch(u);
  if (!res.ok) throw new Error(`search answered ${res.status}`);
  const hits = (await res.json()) as { name: string; display_name: string; lon: string; lat: string; boundingbox: [string, string, string, string] }[];
  return hits.map((h) => {
    const [s, n, w, e] = h.boundingbox.map(Number);
    const name = h.name || h.display_name.split(',')[0];
    return { name, detail: h.display_name.replace(name, '').replace(/^,\s*/, ''), lon: +h.lon, lat: +h.lat, bbox: [w, s, e, n] };
  });
}
