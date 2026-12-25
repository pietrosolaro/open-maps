import { defineConfig } from 'vitest/config';

const api = `http://localhost:${process.env.PORT ?? 8787}`;

export default defineConfig({
  // Relative asset paths so the same build works at / and at /open-maps/ on GitHub Pages.
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: {
    port: 5173,
    // The Strava secret lives on the API server; the browser only ever talks to /api and /auth.
    proxy: { '/api': api, '/auth': api },
  },
  test: { environment: 'node' },
});
