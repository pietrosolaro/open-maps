import { serve } from '@hono/node-server';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { fileStore } from './sessions.ts';

const port = Number(process.env.PORT ?? 8787);
const app = createApp({
  strava: { clientId: process.env.STRAVA_CLIENT_ID ?? '', clientSecret: process.env.STRAVA_CLIENT_SECRET ?? '' },
  appUrl: (process.env.APP_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  sessions: fileStore(fileURLToPath(new URL('.data/sessions.json', import.meta.url))),
});

serve({ fetch: app.fetch, port }, () => {
  console.log(`OpenTrails API on http://localhost:${port}`);
  if (!process.env.STRAVA_CLIENT_ID) console.log('Strava not configured: copy .env.example to .env and fill it in');
});
