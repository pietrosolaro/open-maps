// Openly licensed photos taken near a trail, peak or hut: Wikimedia Commons and Panoramax.
// Nothing is copied. Pictures load from where they live, with their author and licence.
import { readCell, writeCells } from '../osm/cache.ts';
import { NearLines } from '../run/near.ts';

type Pt = [number, number];
export interface Photo { thumb: string; page: string; title: string; author: string; licence: string; date: string }
/** Where to look: a line (or a single point) and how far from it a photo may have been taken. */
export interface Spot { line: Pt[]; within: number }

const text = (html: string) => html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, '’').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const web = (u: unknown): string => (typeof u === 'string' && /^https:\/\//.test(u) ? u : '');

interface CommonsPage {
  title: string; coordinates?: { lat: number; lon: number }[];
  imageinfo?: { thumburl?: string; descriptionurl?: string; mime?: string; extmetadata?: Record<string, { value: string }> }[];
}
interface PanoramaxItem {
  id: string; geometry: { coordinates: Pt }; properties: { datetime?: string; license?: string };
  assets: { thumb?: { href: string } }; providers?: { name: string; roles?: string[] }[];
}

export function nearSpot({ line, within }: Spot): (p: Pt) => boolean {
  const near = new NearLines();
  near.add(line.length > 1 ? line : [line[0], line[0]]);
  return (p) => near.find(p, within) !== null;
}

export function fromCommons(pages: CommonsPage[], near: (p: Pt) => boolean): Photo[] {
  return pages.flatMap((p) => {
    const at = p.coordinates?.[0], i = p.imageinfo?.[0], m = i?.extmetadata;
    if (!at || !near([at.lon, at.lat]) || i?.mime !== 'image/jpeg' || !web(i.thumburl) || !web(i.descriptionurl) || !m?.LicenseShortName) return [];
    return [{ thumb: i.thumburl!, page: i.descriptionurl!, title: p.title.replace(/^File:|\.\w+$/g, ''), author: text(m.Artist?.value ?? '') || 'Unknown author', licence: text(m.LicenseShortName.value), date: (text(m.DateTimeOriginal?.value ?? '').match(/\d{4}/) ?? [''])[0] }];
  });
}

export function fromPanoramax(items: PanoramaxItem[], near: (p: Pt) => boolean): Photo[] {
  return items.flatMap((f) => {
    const thumb = web(f.assets.thumb?.href);
    if (!thumb || !f.properties.license || !near(f.geometry.coordinates)) return [];
    return [{ thumb, page: `https://api.panoramax.xyz/#focus=pic&pic=${encodeURIComponent(f.id)}`, title: 'View from the trail', author: f.providers?.find((x) => x.roles?.includes('producer'))?.name ?? 'Unknown author', licence: f.properties.license, date: (f.properties.datetime ?? '').slice(0, 4) }];
  });
}

async function json(url: string) {
  const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(j.error.info ?? 'error'); // Wikimedia reports "too busy" as a normal answer
  return j;
}

/** Up to 24 photos, remembered for a week. Throws when a service failed and nothing was found,
 * so "busy" is never mistaken for "no photos". */
export async function photosNear(spot: Spot, key: string): Promise<Photo[]> {
  const known = await readCell<Photo[]>('photos:' + key);
  if (known) return known;
  const near = nearSpot(spot), xs = spot.line.map((p) => p[0]), ys = spot.line.map((p) => p[1]);
  const pad = spot.within / 111_000, box = [Math.min(...xs) - pad * 1.5, Math.min(...ys) - pad, Math.max(...xs) + pad * 1.5, Math.max(...ys) + pad];
  const clamp = (v: number) => v.toFixed(5);
  // Commons takes a box of at most about 0.1°, so very long trails are searched around their middle.
  const mx = (box[0] + box[2]) / 2, my = (box[1] + box[3]) / 2, half = 0.049;
  const b = [Math.max(box[0], mx - half), Math.max(box[1], my - half), Math.min(box[2], mx + half), Math.min(box[3], my + half)];
  const q = new URLSearchParams({ action: 'query', generator: 'geosearch', ggsbbox: `${clamp(b[3])}|${clamp(b[0])}|${clamp(b[1])}|${clamp(b[2])}`, ggslimit: '100', ggsnamespace: '6',
    prop: 'imageinfo|coordinates', colimit: '100', iiprop: 'url|mime|extmetadata', iiurlwidth: '400', iiextmetadatafilter: 'LicenseShortName|Artist|DateTimeOriginal', format: 'json', formatversion: '2', origin: '*' });
  const [c, p] = await Promise.allSettled([
    json(`https://commons.wikimedia.org/w/api.php?${q}`).then((j: { query?: { pages: CommonsPage[] } }) => fromCommons(j.query?.pages ?? [], near)),
    json(`https://api.panoramax.xyz/api/search?bbox=${b.map(clamp).join(',')}&limit=60`).then((j: { features: PanoramaxItem[] }) => fromPanoramax(j.features, near)),
  ]);
  // Panoramax photos come in long bursts, so a few are enough.
  const found = [...(c.status === 'fulfilled' ? c.value : []), ...(p.status === 'fulfilled' ? p.value.slice(0, 6) : [])].slice(0, 24);
  const complete = c.status === 'fulfilled' && p.status === 'fulfilled';
  if (!found.length && !complete) throw new Error('A photo service didn’t answer');
  if (complete) void writeCells(new Map([['photos:' + key, found]]));
  return found;
}

/** Wikimedia's own upload page, with the place filled in. People add photos under their own account. */
export const addPhotoUrl = ([lon, lat]: Pt, name: string) =>
  `https://commons.wikimedia.org/wiki/Special:UploadWizard?${new URLSearchParams({ lat: lat.toFixed(5), lon: lon.toFixed(5), description: name })}`;
