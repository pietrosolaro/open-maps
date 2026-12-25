import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromCommons, fromPanoramax, nearSpot, photosNear } from '../src/open/photos.ts';
import { pick, removeReview, reviewsOf, sendReview, subjectUri } from '../src/open/reviews.ts';

const trail: [number, number][] = [[14.0, 37.9], [14.005, 37.9], [14.01, 37.9]];
const near = nearSpot({ line: trail, within: 250 });

describe('photos', () => {
  const page = (lon: number, over = {}) => ({ title: 'File:Pizzo Carbonara.jpg', coordinates: [{ lat: 37.901, lon }],
    imageinfo: [{ thumburl: 'https://thumb.example/a.jpg', descriptionurl: 'https://commons.example/a', mime: 'image/jpeg', extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' }, Artist: { value: '<a href="x">Ana &amp; <b>Bea</b></a>' }, DateTimeOriginal: { value: '2019-06-01 10:00' } }, ...over }] });
  it('credits the author in plain text and drops photos taken elsewhere', () => {
    expect(fromCommons([page(14.005), page(14.05)], near)).toEqual([{ thumb: 'https://thumb.example/a.jpg', page: 'https://commons.example/a', title: 'Pizzo Carbonara', author: 'Ana & Bea', licence: 'CC BY-SA 4.0', date: '2019' }]);
  });
  it('skips anything without a licence or a safe link', () => {
    expect(fromCommons([page(14.005, { extmetadata: {} }), page(14.005, { descriptionurl: 'javascript:alert(1)' }), page(14.005, { mime: 'application/pdf' })], near)).toEqual([]);
    expect(fromPanoramax([{ id: 'x', geometry: { coordinates: [14.005, 37.9] }, properties: {}, assets: { thumb: { href: 'https://p.example/t.jpg' } } }], near)).toEqual([]);
  });
  it('doesn’t mistake "too busy" for no photos', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => Response.json(u.includes('commons') ? { error: { info: 'Search is currently too busy.' } } : { features: [] })));
    await expect(photosNear({ line: trail, within: 250 }, 'way/7')).rejects.toThrow();
    vi.stubGlobal('fetch', vi.fn(async (u: string) => Response.json(u.includes('commons') ? {} : { features: [] })));
    expect(await photosNear({ line: trail, within: 250 }, 'way/7')).toEqual([]);
  });
  it('works when one service is down, and says so when both are', async () => {
    vi.stubGlobal('fetch', vi.fn(async (u: string) => (u.includes('commons') ? Response.json({ query: { pages: [page(14.005)] } }) : new Response('', { status: 503 }))));
    expect(await photosNear({ line: trail, within: 250 }, 'way/7')).toHaveLength(1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(photosNear({ line: trail, within: 250 }, 'way/7')).rejects.toThrow();
  });
});

describe('reviews', () => {
  const subject = { osm: 'way/7', name: 'Sentiero 551 & co', line: trail };
  const raw = (over: object, sub = 'geo:37.9,14.005?q=Bar&u=30') => ({ signature: 's', kid: 'k', payload: { iat: 1_790_000_000, sub, rating: 75, ...over } });
  let store: Record<string, string>;
  beforeEach(() => { store = {}; vi.stubGlobal('localStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } }); });
  afterEach(() => vi.unstubAllGlobals());

  it('describes a trail by its middle and reach', () => {
    expect(subjectUri(subject)).toMatch(/^geo:37\.900000,14\.005000\?q=Sentiero%20551%20%26%20co&u=4\d\d$/);
    expect(subjectUri({ ...subject, name: '' })).toMatch(/\?u=\d+$/);
  });
  it('keeps reviews of this trail only, whatever version of it was reviewed', () => {
    const got = pick([raw({ metadata: { osm_id: 'way/7/3', nickname: 'Ana' } }), raw({ metadata: { osm_id: 'way/8' } }), raw({}), raw({}, 'geo:37.9,14.005?q=Sentiero%20551%20%26%20co&u=30'), raw({ action: 'report_abuse' })], subject, 'k');
    expect(got.map((r) => r.by)).toEqual(['Ana', 'Anonymous']);
    expect(got[0]).toMatchObject({ stars: 4, mine: true });
  });
  it('signs with one key per browser, then can delete with it', async () => {
    const sent: { sub: string; action?: string; rating?: number; metadata: Record<string, string> }[] = [], kids: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!init?.method || init.method === 'GET') return Response.json({ reviews: [] });
      const [head, body] = String(init.body).split('.').slice(0, 2).map((x) => JSON.parse(Buffer.from(x, 'base64url').toString()));
      sent.push(body); kids.push(head.kid);
      return new Response('true');
    }));
    await expect(removeReview('abc')).rejects.toThrow(); // no key yet
    await sendReview(subject, { stars: 5, opinion: ' Lovely ', nickname: '' });
    await removeReview('abc');
    expect(sent[0]).toMatchObject({ rating: 100, opinion: 'Lovely', metadata: { osm_id: 'way/7', client_id: 'https://pietrosolaro.github.io/open-maps/' } });
    expect(sent[0].metadata).not.toHaveProperty('nickname');
    expect(sent[1]).toMatchObject({ sub: 'urn:maresi:abc', action: 'delete' });
    expect(new Set(kids).size).toBe(1);
    expect(await reviewsOf(subject)).toEqual([]);
  });
});
