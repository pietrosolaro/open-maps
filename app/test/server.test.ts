import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { localStores } from '../server/sessions.ts';

const APP = 'http://localhost:5173';
type Call = { url: URL; init?: RequestInit };

/** Fake Strava: records calls and answers token, activities and streams requests. */
function fakeStrava(over: Partial<Record<'token' | 'activities' | 'streams', () => Response>> = {}) {
  const calls: Call[] = [];
  let tokenN = 0;
  const fetch = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init });
    if (url.pathname === '/oauth/token') {
      if (over.token) return over.token();
      tokenN++;
      return Response.json({ access_token: 'acc' + tokenN, refresh_token: 'ref' + tokenN, expires_at: Math.floor(Date.now() / 1000) + 6 * 3600, athlete: { id: 7, firstname: 'Ana', lastname: 'García' } });
    }
    if (url.pathname === '/api/v3/athlete/activities') {
      if (over.activities) return over.activities();
      return Response.json([
        { id: 1, name: 'Hike', sport_type: 'Hike', start_date: '2026-07-01T08:00:00Z', distance: 8123.4, map: { summary_polyline: '_p~iF~ps|U_ulLnnqC' } },
        { id: 2, name: 'Run', sport_type: 'Run', start_date: '2026-07-02T08:00:00Z', distance: 5000, map: { summary_polyline: '_p~iF~ps|U_ulLnnqC' } },
        { id: 4, name: 'Ride', sport_type: 'Ride', start_date: '2026-07-04T08:00:00Z', distance: 9000, map: { summary_polyline: '_p~iF~ps|U_ulLnnqC' } },
        { id: 3, name: 'Indoor walk', sport_type: 'Walk', start_date: '2026-07-03T08:00:00Z', distance: 1000, map: { summary_polyline: '' } },
      ]);
    }
    if (url.pathname === '/api/v3/activities/1/streams') {
      if (over.streams) return over.streams();
      return Response.json({ latlng: { data: [[43.2, -4.84], [43.21, -4.83]] }, altitude: { data: [1100, 1200] } });
    }
    return new Response('not found', { status: 404 });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function setup(over?: Parameters<typeof fakeStrava>[0]) {
  const strava = fakeStrava(over);
  const stores = localStores(null);
  const sessions = stores.sessions;
  const app = createApp({
    strava: { clientId: '123', clientSecret: 'shh', fetch: strava.fetch }, appUrl: APP, stores,
  });
  const jar = new Map<string, string>();
  const req = async (path: string, init: RequestInit = {}) => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await app.request(path, { ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers as object) } });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const [k, v] = kv.split('=');
      if (v) jar.set(k, v); else jar.delete(k);
    }
    return res;
  };
  /** Goes through the OAuth dance and returns the state used. */
  const login = async (scope = 'read,activity:read_all') => {
    const start = await req('/auth/strava/start');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    return req(`/auth/strava/callback?code=abc&state=${state}&scope=${scope}`);
  };
  return { req, login, strava, sessions, stores, jar };
}

describe('Strava OAuth', () => {
  it('redirects to Strava asking for activity:read_all with our callback', async () => {
    const { req } = setup();
    const res = await req('/auth/strava/start');
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.origin + loc.pathname).toBe('https://www.strava.com/oauth/authorize');
    expect(loc.searchParams.get('scope')).toBe('read,activity:read_all');
    expect(loc.searchParams.get('redirect_uri')).toBe(`${APP}/auth/strava/callback`);
    expect(loc.searchParams.get('client_id')).toBe('123');
  });

  it('exchanges the code server-side and never sends tokens to the browser', async () => {
    const { req, login, strava } = setup();
    const res = await login();
    expect(res.headers.get('location')).toBe(`${APP}/?strava=connected`);
    const tokenCall = strava.calls.find((c) => c.url.pathname === '/oauth/token')!;
    expect(String(tokenCall.init?.body)).toContain('client_secret=shh');
    const status = await (await req('/api/strava/status')).json();
    expect(status).toEqual({ configured: true, connected: true, athlete: 'Ana García' });
    expect(JSON.stringify(status)).not.toContain('acc1');
  });

  it('rejects a callback whose state does not match (CSRF)', async () => {
    const { req } = setup();
    await req('/auth/strava/start');
    const res = await req('/auth/strava/callback?code=abc&state=forged&scope=read,activity:read_all');
    expect(res.status).toBe(400);
  });

  it('asks again when the user unticks activity access', async () => {
    const { login, req } = setup();
    expect((await login('read')).headers.get('location')).toBe(`${APP}/?strava=need_activity_scope`);
    expect((await (await req('/api/strava/status')).json()).connected).toBe(false);
  });

  it('reports Strava as unconfigured without credentials', async () => {
    const app = createApp({ strava: { clientId: '', clientSecret: '' }, appUrl: APP, stores: localStores(null) });
    expect((await app.request('/auth/strava/start')).status).toBe(503);
    expect(await (await app.request('/api/strava/status')).json()).toMatchObject({ configured: false });
  });
});

describe('Strava walks', () => {
  let t: ReturnType<typeof setup>;
  beforeEach(async () => { t = setup(); await t.login(); });

  it('lists only walks, hikes and runs that have a route, as previews', async () => {
    const body = await (await t.req('/api/strava/walks?page=1')).json();
    expect(body.done).toBe(true);
    expect(body.walks.map((w: { sport: string }) => w.sport)).toEqual(['hike', 'run']);
    expect(body.walks[0]).toMatchObject({ id: 'strava:1', source: 'strava_api', sport: 'hike', distanceM: 8123, preview: true });
    expect(body.walks[0].coords[0]).toEqual([-120.2, 38.5]);
    const call = t.strava.calls.find((c) => c.url.pathname === '/api/v3/athlete/activities')!;
    expect(call.url.searchParams.get('per_page')).toBe('100');
    expect((call.init?.headers as Record<string, string>).authorization).toBe('Bearer acc1');
  });

  it('returns the full track as [lon, lat, ele]', async () => {
    const body = await (await t.req('/api/strava/walks/1/track')).json();
    expect(body.coords).toEqual([[-4.84, 43.2, 1100], [-4.83, 43.21, 1200]]);
    expect((await t.req('/api/strava/walks/1%2F..%2Fx/track')).status).toBe(400);
  });

  it('refreshes an expired access token before calling Strava', async () => {
    const id = t.jar.get('ot_sid')!;
    const s = (await t.sessions.get(id))!;
    await t.sessions.set(id, { strava: { ...s.strava!, expiresAt: Math.floor(Date.now() / 1000) + 60 } });
    await t.req('/api/strava/walks');
    const tokenCalls = t.strava.calls.filter((c) => c.url.pathname === '/oauth/token');
    expect(String(tokenCalls.at(-1)!.init?.body)).toContain('grant_type=refresh_token');
    expect((await t.sessions.get(id))!.strava!.accessToken).toBe('acc2');
  });

  it('needs a Strava connection', async () => {
    t.jar.clear();
    expect((await t.req('/api/strava/walks')).status).toBe(401);
  });

  it('passes Strava rate limiting through as 429', async () => {
    const r = setup({ activities: () => new Response('', { status: 429 }) });
    await r.login();
    const res = await r.req('/api/strava/walks');
    expect(res.status).toBe(429);
    expect((await res.json()).error).toMatch(/rate limit/);
  });

  it('drops the connection when Strava revokes the token', async () => {
    const r = setup({ activities: () => new Response('', { status: 401 }) });
    await r.login();
    expect((await r.req('/api/strava/walks')).status).toBe(502);
    expect((await (await r.req('/api/strava/status')).json()).connected).toBe(false);
  });

  it('disconnects on logout', async () => {
    await t.req('/auth/strava/logout', { method: 'POST' });
    expect((await (await t.req('/api/strava/status')).json()).connected).toBe(false);
  });
});

describe('heatmap API', () => {
  const contribution = (walkKey: string, extra: object = {}) => ({
    kind: 'walk', source: 'strava_archive', walkKey, week: '2026-W30', trailIds: ['t1', 't2'], startCell: [-484, 4320], startSlot: 990_000, ...extra,
  });
  /** Fake OpenStreetMap: knows two logins, an old account and one made four days ago. */
  const osmFetch = (async (_: URL | string, init?: RequestInit) => {
    const who = { 'Bearer old': { id: 42, account_created: '2015-01-01T00:00:00Z' }, 'Bearer new': { id: 43, account_created: '2026-12-15T00:00:00Z' } }[(init?.headers as Record<string, string>).authorization];
    return who ? Response.json({ user: who }) : new Response('', { status: 401 });
  }) as typeof fetch;
  const make = (over: object = {}) => {
    const stores = localStores(null);
    const app = createApp({ strava: { clientId: '', clientSecret: '' }, appUrl: APP, stores, heatmapMinPeople: 1, now: () => new Date('2026-12-19T12:00:00Z'), osmFetch, ...over });
    const as = (login: string | null) => ({ 'content-type': 'application/json', ...(login ? { authorization: 'Bearer ' + login } : {}) });
    return {
      stores,
      post: (list: object[], login: string | null = 'old') => app.request('/api/heatmap/contributions', { method: 'POST', headers: as(login), body: JSON.stringify({ contributions: list }) }),
      remove: (login: string | null) => app.request('/api/heatmap/contributions', { method: 'DELETE', headers: as(login) }),
      map: async () => (await app.request('/api/heatmap')).json(),
    };
  };

  it('needs an OpenStreetMap login to share or delete', async () => {
    const t = make();
    expect((await t.post([contribution('w1')], null)).status).toBe(401);
    expect((await t.post([contribution('w1')], 'forged')).status).toBe(401);
    expect((await t.remove('forged')).status).toBe(401);
  });

  it('stores hashed contributions, dedupes re-shares, and publishes past weeks', async () => {
    const t = make();
    expect(await (await t.post([contribution('strava:1'), contribution('strava:2', { week: 'bad' })])).json()).toEqual({ accepted: 1, rejected: 1, countsFrom: null });
    await t.post([contribution('strava:1')]);
    const rows = await t.stores.heatmap.all();
    expect(rows).toHaveLength(1);
    expect(rows[0].person).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0].walkKey).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain('strava:1');
    expect(await t.map()).toMatchObject({ trails: { t1: 1, t2: 1 }, runs: {} });
  });

  it('refuses anything that came through Strava’s API', async () => {
    const t = make();
    expect(await (await t.post([contribution('strava:1', { source: 'strava_api' })])).json()).toMatchObject({ accepted: 0, rejected: 1 });
    expect(await t.stores.heatmap.all()).toEqual([]);
  });

  it('keeps a new account’s walks but doesn’t count them until it is 30 days old', async () => {
    const t = make();
    expect(await (await t.post([contribution('w')], 'new')).json()).toEqual({ accepted: 1, rejected: 0, countsFrom: '2027-01-14' });
    expect((await t.map()).trails).toEqual({});
  });

  it('holds back the current week', async () => {
    const t = make();
    await t.post([contribution('w', { week: '2026-W51' })]);
    expect((await t.map()).trails).toEqual({});
  });

  it('removes everything a person shared on request, and nobody else’s', async () => {
    const t = make();
    await t.post([contribution('a'), contribution('b')]);
    await t.post([contribution('a')], 'new');
    expect(await (await t.remove('old')).json()).toEqual({ deleted: 2 });
    expect(await t.stores.heatmap.all()).toHaveLength(1);
  });

  it('won’t store anything on a public site without the salt, or when OpenStreetMap is down', async () => {
    expect((await make({ appUrl: 'https://opentrails.example' }).post([contribution('a')])).status).toBe(503);
    expect((await make({ osmFetch: async () => new Response('', { status: 500 }) }).post([contribution('a')])).status).toBe(502);
  });
});
