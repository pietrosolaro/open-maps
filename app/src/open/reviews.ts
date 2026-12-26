// Reviews on Mangrove, an open review service: anyone can read and reuse them, and apps such as
// MapComplete use the same ones. There's no account. A key kept in this browser signs what you
// write, so only this browser can delete it.
import { deleteReview, generateKeypair, getReviews, jwkToKeypair, keypairToJwk, publicToPem, ratingToStars, signAndSubmitReview, starsToRating } from 'mangrove-reviews';
import { nearSpot } from './photos.ts';
import { haversineM } from '../walks/types.ts';

type Pt = [number, number];
export interface Subject { osm: string; name: string; line: Pt[] }
export interface Review { id: string; stars: number | null; opinion: string; by: string; date: string; mine: boolean }

const KEY = 'opentrails.reviewKey';
export const CLIENT = 'https://pietrosolaro.github.io/open-maps/';
export const MAX_LENGTH = 1000;

const middle = (line: Pt[]) => line[Math.floor(line.length / 2)];

/** The Mangrove subject for a place: a point, how far the place reaches from it, and its name. */
export function subjectUri({ line, name }: Subject, forSearch = false): string {
  const [lon, lat] = middle(line);
  const reach = Math.min(5000, Math.ceil(Math.max(...line.map((p) => haversineM(p, [lon, lat]))) + (forSearch ? 150 : 30)));
  return `geo:${lat.toFixed(6)},${lon.toFixed(6)}?${forSearch || !name ? '' : `q=${encodeURIComponent(name)}&`}u=${reach}`;
}

interface Raw { signature: string; kid: string; payload: { iat: number; sub: string; rating?: number; opinion?: string; action?: string; metadata?: { osm_id?: string; client_id?: string; nickname?: string } } }

/** Keeps reviews of this very place. Others nearby could be about a car park or a restaurant. */
export function pick(raw: Raw[], subject: Subject, myKey: string | null): Review[] {
  const near = nearSpot({ line: subject.line, within: 100 });
  return raw.filter(({ payload: p }) => {
    if (p.action) return false;
    const m = p.metadata ?? {};
    if (m.osm_id) return m.osm_id.split('/').slice(0, 2).join('/') === subject.osm;
    const at = p.sub.match(/^geo:(-?[\d.]+),(-?[\d.]+)/);
    return !!at && !!subject.name && p.sub.includes(`q=${encodeURIComponent(subject.name)}`) && near([Number(at[2]), Number(at[1])]);
  }).map(({ signature, kid, payload: p }) => ({
    id: signature, stars: ratingToStars(p.rating) ?? null, opinion: p.opinion ?? '', by: p.metadata?.nickname?.trim() || 'Anonymous',
    date: new Date(p.iat * 1000).toISOString().slice(0, 10), mine: kid === myKey,
  })).sort((a, b) => b.date.localeCompare(a.date));
}

async function keypair(create: boolean) {
  const saved = localStorage.getItem(KEY);
  if (saved) return jwkToKeypair(JSON.parse(saved));
  if (!create) return null;
  const fresh = await generateKeypair();
  localStorage.setItem(KEY, JSON.stringify(await keypairToJwk(fresh)));
  return fresh;
}

export async function reviewsOf(subject: Subject): Promise<Review[]> {
  const keys = await keypair(false);
  const { reviews } = await getReviews({ sub: subjectUri(subject, true), limit: 200 });
  return pick(reviews as unknown as Raw[], subject, keys && (await publicToPem(keys.publicKey)));
}

export async function sendReview(subject: Subject, r: { stars: number | null; opinion: string; nickname: string }): Promise<void> {
  const payload = { sub: subjectUri(subject), ...(r.stars === null ? {} : { rating: starsToRating(r.stars) }), opinion: r.opinion.trim().slice(0, MAX_LENGTH),
    metadata: { client_id: CLIENT, osm_id: subject.osm, ...(r.nickname.trim() ? { nickname: r.nickname.trim().slice(0, 40) } : {}) } };
  await signAndSubmitReview((await keypair(true))!, payload as Parameters<typeof signAndSubmitReview>[1]);
}

export async function removeReview(id: string): Promise<void> {
  const keys = await keypair(false);
  if (!keys) throw new Error('This browser doesn’t hold the key for that review.');
  await deleteReview(keys, id);
}
