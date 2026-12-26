// Ground height anywhere, from the open terrain tiles the map already draws its contours from.
import type { Bbox } from '../osm/cells.ts';

const URL_OF = (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const SIZE = 256;
export type Pixels = { width: number; data: ArrayLike<number>; channels: number };
export type Decode = (png: Blob) => Promise<Pixels>;

/** Decodes a picture in the browser without letting it adjust the colours, which hold the heights. */
const browserDecode: Decode = async (blob) => {
  const img = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = new OffscreenCanvas(img.width, img.height).getContext('2d', { willReadFrequently: true })!;
  c.drawImage(img, 0, 0);
  return { width: img.width, data: c.getImageData(0, 0, img.width, img.height).data, channels: 4 };
};

export interface Terrain { at(lon: number, lat: number): number | null }

const known = new Map<string, Promise<Float32Array | null>>();

export async function loadTerrain([w, s, e, n]: Bbox, decode: Decode = browserDecode): Promise<Terrain> {
  const X = (lon: number, z: number) => ((lon + 180) / 360) * 2 ** z;
  const Y = (lat: number, z: number) => { const r = (lat * Math.PI) / 180; return ((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2) * 2 ** z; };
  // Detailed enough to see a hillside (about 30 m), without fetching dozens of tiles.
  let z = 12;
  while (z > 9 && (Math.floor(X(e, z)) - Math.floor(X(w, z)) + 1) * (Math.floor(Y(s, z)) - Math.floor(Y(n, z)) + 1) > 20) z--;
  const tiles = new Map<string, Float32Array | null>(), jobs: Promise<void>[] = [];
  for (let x = Math.floor(X(w, z)); x <= X(e, z); x++) for (let y = Math.floor(Y(n, z)); y <= Y(s, z); y++) {
    const k = `${z}/${x}/${y}`;
    let job = known.get(k);
    if (!job) {
      job = (async () => {
        const res = await fetch(URL_OF(z, x, y), { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) return null;
        const p = await decode(await res.blob()), out = new Float32Array(SIZE * SIZE);
        for (let i = 0; i < out.length; i++) out[i] = p.data[i * p.channels] * 256 + p.data[i * p.channels + 1] + p.data[i * p.channels + 2] / 256 - 32768;
        return out;
      })().catch(() => { known.delete(k); return null; });
      known.set(k, job);
      if (known.size > 60) known.delete(known.keys().next().value!);
    }
    jobs.push(job.then((t) => { tiles.set(`${x}/${y}`, t); }));
  }
  await Promise.all(jobs);
  const pixel = (px: number, py: number) => {
    const t = tiles.get(`${Math.floor(px / SIZE)}/${Math.floor(py / SIZE)}`);
    return t ? t[(py % SIZE) * SIZE + (px % SIZE)] : null;
  };
  return {
    at(lon, lat) {
      const px = X(lon, z) * SIZE - 0.5, py = Y(lat, z) * SIZE - 0.5, x = Math.floor(px), y = Math.floor(py), fx = px - x, fy = py - y;
      const a = pixel(x, y), b = pixel(x + 1, y), c = pixel(x, y + 1), d = pixel(x + 1, y + 1);
      if (a === null || b === null || c === null || d === null) return a ?? b ?? c ?? d;
      return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    },
  };
}
