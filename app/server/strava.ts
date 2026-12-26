// Strava API client. Only the server talks to Strava, because the token exchange needs the
// app's client secret (Strava has no PKCE flow for public clients).
import { type Coord, type Walk, decodePolyline, isFootSport, normaliseSport } from '../src/walks/types.ts';

export const STRAVA_BASE = 'https://www.strava.com';

export interface StravaTokens {
  accessToken: string;
  refreshToken: string;
  /** Unix seconds */
  expiresAt: number;
  athleteId: number;
  athleteName: string;
}

export interface StravaConfig {
  clientId: string;
  clientSecret: string;
  fetch?: typeof fetch;
}

export class StravaError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export function authorizeUrl(cfg: StravaConfig, redirectUri: string, state: string): string {
  const u = new URL('/oauth/authorize', STRAVA_BASE);
  u.search = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    approval_prompt: 'auto',
    // read_all so private hikes (common: people hide walks that start at home) are included.
    scope: 'read,activity:read_all',
    state,
  }).toString();
  return u.toString();
}

async function tokenRequest(cfg: StravaConfig, body: Record<string, string>) {
  const res = await (cfg.fetch ?? fetch)(new URL('/oauth/token', STRAVA_BASE), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...body }),
  });
  if (!res.ok) throw new StravaError(`Strava token request failed (${res.status})`, res.status);
  return (await res.json()) as {
    access_token: string; refresh_token: string; expires_at: number;
    athlete?: { id: number; firstname?: string; lastname?: string };
  };
}

export async function exchangeCode(cfg: StravaConfig, code: string): Promise<StravaTokens> {
  const t = await tokenRequest(cfg, { code, grant_type: 'authorization_code' });
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token,
    expiresAt: t.expires_at,
    athleteId: t.athlete?.id ?? 0,
    athleteName: [t.athlete?.firstname, t.athlete?.lastname].filter(Boolean).join(' '),
  };
}

/** Returns fresh tokens if the access token expires within 5 minutes, else the same object. */
export async function ensureFresh(cfg: StravaConfig, tokens: StravaTokens, now = Date.now() / 1000): Promise<StravaTokens> {
  if (tokens.expiresAt - now > 300) return tokens;
  const t = await tokenRequest(cfg, { refresh_token: tokens.refreshToken, grant_type: 'refresh_token' });
  return { ...tokens, accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: t.expires_at };
}

async function api<T>(cfg: StravaConfig, tokens: StravaTokens, path: string, params: Record<string, string> = {}): Promise<T> {
  const u = new URL('/api/v3' + path, STRAVA_BASE);
  u.search = new URLSearchParams(params).toString();
  const res = await (cfg.fetch ?? fetch)(u, { headers: { authorization: `Bearer ${tokens.accessToken}` } });
  if (res.status === 429) throw new StravaError('Strava rate limit reached; try again in 15 minutes', 429);
  if (!res.ok) throw new StravaError(`Strava API ${path} failed (${res.status})`, res.status);
  return (await res.json()) as T;
}

interface StravaActivity {
  id: number;
  name: string;
  sport_type?: string;
  type?: string;
  start_date: string;
  distance: number;
  map?: { summary_polyline?: string | null };
}

/**
 * One page of the athlete's walks, hikes and runs, newest first, with Strava's simplified route
 * as a preview. One API request per page of 100 activities.
 */
export async function listWalks(cfg: StravaConfig, tokens: StravaTokens, page: number): Promise<{ walks: Walk[]; done: boolean }> {
  const acts = await api<StravaActivity[]>(cfg, tokens, '/athlete/activities', { page: String(page), per_page: '100' });
  const walks: Walk[] = [];
  for (const a of acts) {
    const sport = a.sport_type ?? a.type;
    const poly = a.map?.summary_polyline;
    if (!isFootSport(sport) || !poly) continue;
    walks.push({
      id: 'strava:' + a.id,
      source: 'strava_api',
      name: a.name,
      sport: normaliseSport(sport),
      startTime: a.start_date,
      distanceM: Math.round(a.distance),
      coords: decodePolyline(poly),
      preview: true,
    });
  }
  return { walks, done: acts.length < 100 };
}

/** Full-resolution track for one activity. One API request. */
export async function walkTrack(cfg: StravaConfig, tokens: StravaTokens, activityId: string): Promise<Coord[]> {
  const s = await api<{ latlng?: { data: [number, number][] }; altitude?: { data: number[] } }>(
    cfg, tokens, `/activities/${encodeURIComponent(activityId)}/streams`,
    { keys: 'latlng,altitude', key_by_type: 'true' },
  );
  const ll = s.latlng?.data ?? [];
  const alt = s.altitude?.data;
  return ll.map(([lat, lon], i) => (alt?.[i] !== undefined ? [lon, lat, alt[i]] : [lon, lat]));
}
