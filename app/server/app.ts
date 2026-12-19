import { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { randomBytes } from 'node:crypto';
import { type StravaConfig, type StravaTokens, StravaError, authorizeUrl, ensureFresh, exchangeCode, listWalks, walkTrack } from './strava.ts';
import type { SessionStore } from './sessions.ts';

export interface AppConfig {
  strava: StravaConfig;
  /** Public URL of the web app, e.g. http://localhost:5173 */
  appUrl: string;
  sessions: SessionStore;
}

const SID = 'ot_sid';
const STATE = 'ot_oauth_state';

export function createApp(cfg: AppConfig) {
  const app = new Hono();
  const secure = cfg.appUrl.startsWith('https:');
  const redirectUri = `${cfg.appUrl}/auth/strava/callback`;
  const stravaConfigured = Boolean(cfg.strava.clientId && cfg.strava.clientSecret);

  const sessionId = (c: Parameters<typeof getCookie>[0]) => {
    let id = getCookie(c, SID);
    if (!id || !cfg.sessions.get(id)) {
      id = randomBytes(24).toString('base64url');
      cfg.sessions.set(id, {});
      setCookie(c, SID, id, { httpOnly: true, sameSite: 'Lax', secure, path: '/', maxAge: 60 * 60 * 24 * 180 });
    }
    return id;
  };

  app.get('/auth/strava/start', (c) => {
    if (!stravaConfigured) return c.text('Strava is not configured on the server (see app/.env.example)', 503);
    sessionId(c);
    const state = randomBytes(16).toString('base64url');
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
    const id = sessionId(c);
    try {
      const strava = await exchangeCode(cfg.strava, code);
      cfg.sessions.set(id, { ...cfg.sessions.get(id), strava });
    } catch {
      return c.redirect(`${cfg.appUrl}/?strava=error`);
    }
    return c.redirect(`${cfg.appUrl}/?strava=connected`);
  });

  app.post('/auth/strava/logout', (c) => {
    const id = getCookie(c, SID);
    if (id) cfg.sessions.set(id, { ...cfg.sessions.get(id), strava: undefined });
    return c.json({ ok: true });
  });

  app.get('/api/strava/status', (c) => {
    const s = cfg.sessions.get(getCookie(c, SID) ?? '');
    return c.json({ configured: stravaConfigured, connected: Boolean(s?.strava), athlete: s?.strava?.athleteName ?? null });
  });

  // Strava-backed routes: refresh the token if needed and map Strava errors to JSON.
  const withStrava = async <T>(c: Parameters<typeof getCookie>[0], fn: (t: StravaTokens) => Promise<T>) => {
    const id = getCookie(c, SID) ?? '';
    const s = cfg.sessions.get(id);
    if (!s?.strava) return { status: 401 as const, body: { error: 'not connected to Strava' } };
    try {
      const fresh = await ensureFresh(cfg.strava, s.strava);
      if (fresh !== s.strava) cfg.sessions.set(id, { ...s, strava: fresh });
      return { status: 200 as const, body: await fn(fresh) };
    } catch (e) {
      if (e instanceof StravaError) {
        if (e.status === 401) cfg.sessions.set(id, { ...s, strava: undefined });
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

  return app;
}
