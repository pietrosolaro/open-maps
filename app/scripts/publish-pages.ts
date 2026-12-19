// Copies the built app (dist/) to the repository root, which GitHub Pages serves.
// The static site has no API server, so "Connect with Strava" shows as not set up there;
// the map and file / Strava archive import work fully.
import { cpSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const app = fileURLToPath(new URL('..', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));

for (const dir of ['assets', 'data']) rmSync(root + dir, { recursive: true, force: true });
cpSync(app + 'dist/index.html', root + 'index.html');
cpSync(app + 'dist/assets', root + 'assets', { recursive: true });
cpSync(app + 'dist/data', root + 'data', { recursive: true });
writeFileSync(root + '.nojekyll', '');
console.log('Copied dist/ to the repo root for GitHub Pages.');
