// Cloudflare Worker: serves the built site (dist/) and the API from one origin, so the
// Strava login cookie is first-party. Static files are served by Cloudflare directly;
// only /api/* and /auth/* reach this code (see wrangler.jsonc).
import type { D1Database } from '@cloudflare/workers-types';
import { createApp } from '../server/app.ts';
import { d1Stores } from './stores.ts';

export interface Env {
  DB: D1Database;
  STRAVA_CLIENT_ID?: string;
  STRAVA_CLIENT_SECRET?: string;
  HEATMAP_SALT?: string;
  HEATMAP_MIN_PEOPLE?: string;
  HEATMAP_MIN_ACCOUNT_DAYS?: string;
}

export default {
  fetch(request: Request, env: Env, ctx: unknown) {
    const app = createApp({
      strava: { clientId: env.STRAVA_CLIENT_ID ?? '', clientSecret: env.STRAVA_CLIENT_SECRET ?? '' },
      // The site and API share an origin, so the app URL is wherever this request came in.
      appUrl: new URL(request.url).origin,
      stores: d1Stores(env.DB),
      heatmapMinPeople: Number(env.HEATMAP_MIN_PEOPLE ?? 5),
      heatmapMinAccountDays: Number(env.HEATMAP_MIN_ACCOUNT_DAYS ?? 30),
      heatmapSalt: env.HEATMAP_SALT,
    });
    return app.fetch(request, env, ctx as never);
  },
};
