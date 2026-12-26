// The OpenTrails API. Platform-neutral: runs on Node (server/main.ts) and on Cloudflare
// Workers (worker/index.ts); only the stores differ.
import { Hono, type Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { type StravaConfig, type StravaTokens, StravaError, authorizeUrl, ensureFresh, exchangeCode, listWalks, walkTrack } from './strava.ts';
import type { Session, Stores } from './sessions.ts';
import { type ContributionRow, computeHeatmap, sha256Hex, validContribution } from './heatmap.ts';
import { osmAccount } from './osm.ts';
import { isoWeek } from '../src/heatmap/contribution.ts';

export interface AppConfig {
  strava: StravaConfig;
  /** Public URL of the web app, e.g. http://localhost:5173 */
  appUrl: string;
  stores: Stores;
  /** Independent people a trail needs before it shows on the heatmap. */
  heatmapMinPeople?: number;
  /** Accounts younger than this don't count yet. */
  heatmapMinAccountDays?: number;
  /** Stand-in for OpenStreetMap in tests. */
  osmFetch?: typeof fetch;
  /** Mixed into the person hash so hashes can't be matched to accounts without it. */
  heatmapSalt?: string;
  now?: () => Date;
}

const SID = 'ot_sid';
const STATE = 'ot_oauth_state';

function randomId(bytes: number): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createApp(cfg: AppConfig) {
  const app = new Hono<{ Variables: { person: string; accountDay: number } }>();
  const { sessions, heatmap } = cfg.stores;
  const secure = cfg.appUrl.startsWith('https:');
  const redirectUri = `${cfg.appUrl}/auth/strava/callback`;
  const stravaConfigured = Boolean(cfg.strava.clientId && cfg.strava.clientSecret);
  const minPeople = cfg.heatmapMinPeople ?? 5;
  const now = cfg.now ?? (() => new Date());

  const sessionId = async (c: Context) => {
    let id = getCookie(c, SID);
    if (!id || !(await sessions.get(id))) {
      id = randomId(24);
      await sessions.set(id, {});
      setCookie(c, SID, id, { httpOnly: true, sameSite: 'Lax', secure, path: '/', maxAge: 60 * 60 * 24 * 180 });
    }
    return id;
  };
  const currentSession = async (c: Context): Promise<[string, Session | undefined]> => {
    const id = getCookie(c, SID) ?? '';
    return [id, id ? await sessions.get(id) : undefined];
  };
  const personHash = (osmId: number) => sha256Hex(`opentrails-person:${cfg.heatmapSalt ?? ''}:osm:${osmId}`);

  app.get('/auth/strava/start', async (c) => {
    if (!stravaConfigured) return c.text('Strava is not configured on the server (see app/README.md)', 503);
    await sessionId(c);
    const state = randomId(16);
    setCookie(c, STATE, state, { httpOnly: true, sameSite: 'Lax', secure, path: '/auth/strava', maxAge: 600 });
    return c.redirect(authorizeUrl(cfg.strava, redirectUri, state));
  });

  app.get('/auth/strava/callback', async (c) => {
    const { code, state, error, scope } = c.req.query();
    const expected = getCookie(c, STATE);
    deleteCookie(c, STATE, { path: '/auth/strava' });
    if (error) return c.redirect(`${cfg.appUrl}/?strava=denied`);
    if (!code || !state || state !== expected) return c.text('Invalid or expired Strava login, please try again', 400);
    if (!scope?.split(',').includes('activity:read_all')) return c.redirect(`${cfg.appUrl}/?strava=need_activity_scope`);
    const id = await sessionId(c);
    try {
      const strava = await exchangeCode(cfg.strava, code);
      await sessions.set(id, { ...(await sessions.get(id)), strava });
    } catch {
      return c.redirect(`${cfg.appUrl}/?strava=error`);
    }
    return c.redirect(`${cfg.appUrl}/?strava=connected`);
  });

  app.post('/auth/strava/logout', async (c) => {
    const [id, s] = await currentSession(c);
    if (s) await sessions.set(id, { ...s, strava: undefined });
    return c.json({ ok: true });
  });

  app.get('/api/strava/status', async (c) => {
    const [, s] = await currentSession(c);
    return c.json({ configured: stravaConfigured, connected: Boolean(s?.strava), athlete: s?.strava?.athleteName ?? null });
  });

  // Refreshes the Strava token if needed and maps Strava errors to JSON responses.
  const withStrava = async <T>(c: Context, fn: (t: StravaTokens) => Promise<T>) => {
    const [id, s] = await currentSession(c);
    if (!s?.strava) return { status: 401 as const, body: { error: 'not connected to Strava' } };
    try {
      const fresh = await ensureFresh(cfg.strava, s.strava);
      if (fresh !== s.strava) await sessions.set(id, { ...s, strava: fresh });
      return { status: 200 as const, body: await fn(fresh) };
    } catch (e) {
      if (e instanceof StravaError) {
        if (e.status === 401) await sessions.set(id, { ...s, strava: undefined });
        return { status: (e.status === 429 ? 429 : 502) as 429 | 502, body: { error: e.message } };
      }
      throw e;
    }
  };

  app.get('/api/strava/walks', async (c) => {
    const page = Math.max(1, Number(c.req.query('page') ?? 1) || 1);
    const r = await withStrava(c, (t) => listWalks(cfg.strava, t, page));
    return c.json(r.body, r.status);
  });

  app.get('/api/strava/walks/:id/track', async (c) => {
    const id = c.req.param('id');
    if (!/^\d+$/.test(id)) return c.json({ error: 'bad activity id' }, 400);
    const r = await withStrava(c, async (t) => ({ coords: await walkTrack(cfg.strava, t, id) }));
    return c.json(r.body, r.status);
  });

  // ---------- Heatmap ----------

  const today = () => Math.floor(now().getTime() / 86_400_000);
  const minAccountDays = cfg.heatmapMinAccountDays ?? 30;

  app.get('/api/heatmap', async (c) => {
    const map = computeHeatmap(await heatmap.all(), { minPeople, currentWeek: isoWeek(now()), newestAccountDay: today() - minAccountDays });
    c.header('cache-control', 'public, max-age=300');
    return c.json(map);
  });

  // One OpenStreetMap account = one person.
  app.use('/api/heatmap/contributions', async (c, next) => {
    // Without the salt, hashes could be matched back to accounts, so refuse to store any.
    if (secure && !cfg.heatmapSalt) return c.json({ error: 'sharing isn’t set up on the server yet' }, 503);
    let account;
    try { account = await osmAccount(c.req.header('authorization'), cfg.osmFetch); } catch { return c.json({ error: 'OpenStreetMap isn’t answering, try again later' }, 502); }
    if (!account) return c.json({ error: 'sign in with OpenStreetMap to share walks' }, 401);
    c.set('person', await personHash(account.id));
    c.set('accountDay', account.createdDay);
    await next();
  });

  app.post('/api/heatmap/contributions', async (c) => {
    const person = c.get('person'), accountDay = c.get('accountDay');
    const body = await c.req.json().catch(() => null) as { contributions?: unknown[] } | null;
    const list = Array.isArray(body?.contributions) ? body.contributions : null;
    if (!list || list.length > 2000) return c.json({ error: 'expected { contributions: [...] } (max 2000)' }, 400);
    const rows: ContributionRow[] = [];
    let rejected = 0;
    for (const x of list) {
      const v = validContribution(x);
      if (!v) { rejected++; continue; }
      // Hash the walk key too: a raw "strava:<activity id>" would point back to the activity.
      rows.push({ ...v, person, accountDay, walkKey: await sha256Hex(person + ':' + v.walkKey) });
    }
    await heatmap.put(rows);
    // Tells people with a new account when their walks start to count.
    const countsFrom = accountDay + minAccountDays;
    return c.json({ accepted: rows.length, rejected, countsFrom: countsFrom > today() ? new Date(countsFrom * 86_400_000).toISOString().slice(0, 10) : null });
  });

  app.delete('/api/heatmap/contributions', async (c) => c.json({ deleted: await heatmap.deletePerson(c.get('person')) }));

  return app;
}
