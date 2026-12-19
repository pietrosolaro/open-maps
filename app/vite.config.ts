import { defineConfig } from 'vitest/config';

const api = `http://localhost:${process.env.PORT ?? 8787}`;

export default defineConfig({
  server: {
    port: 5173,
    // The Strava secret lives on the API server; the browser only ever talks to /api and /auth.
    proxy: { '/api': api, '/auth': api },
  },
  test: { environment: 'node' },
});
