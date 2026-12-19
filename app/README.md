# OpenTrails web app

Map of the Picos de Europa trails from OpenStreetMap, coloured by difficulty (SAC), confidence
(how many people have edited them) and freshness (when they were last edited). You can bring in
your own walks from GPX/TCX/FIT files, your Strava archive, or by connecting Strava.

## Run it locally

```sh
cd app
npm install
cp .env.example .env   # add Strava credentials, optional
npm run dev            # web on http://localhost:5173, API on :8787 (Node)
```

`npm run dev:worker` runs the same thing in Cloudflare's local runtime with a local D1 database
(put Strava credentials in `app/.dev.vars` instead of `.env`).

## Deploy to Cloudflare (site + API + heatmap database)

One-time setup, from your own machine:

```sh
cd app
npx wrangler login                       # opens the browser
npx wrangler d1 create opentrails        # copy the database_id into wrangler.jsonc
npx wrangler secret put STRAVA_CLIENT_ID
npx wrangler secret put STRAVA_CLIENT_SECRET
npx wrangler secret put HEATMAP_SALT     # any long random string; keep it, changing it resets who-is-who
```

Then, each time:

```sh
npm run deploy    # build, apply database migrations, deploy
```

The site is then at `https://opentrails.<your-subdomain>.workers.dev`. In the Strava API settings,
set **Authorization Callback Domain** to that host.

## Strava

1. Create an API application at https://www.strava.com/settings/api
2. Set **Authorization Callback Domain** to `localhost` for local work, or the workers.dev host.
3. Put the Client ID and Client Secret in `.env` (Node), `.dev.vars` (local Worker), or Cloudflare secrets.

New Strava apps only allow **one connected athlete** (you) until Strava approves a capacity
increase. Ask Strava for more before inviting friends. Strava's rate limits are per app, shared by
every user, so the app fetches full-resolution tracks only when someone opens a walk.

Without Strava you can still import your whole history: Strava → Settings → My Account →
Download or Delete Your Account → Request your archive, then drop the ZIP on the app.

## Heatmap

Opt-in, under My walks, for Strava-connected users (one Strava account = one person). Each walk is
matched to trails in the browser after trimming 300–800 m off both ends; the server receives only
trail ids, the ISO week, and a ~1 km start cell and 30-minute slot used to spot group walks. The
public map counts independent people per trail: group walks count once, accounts that walk together
twice are linked, a trail needs `HEATMAP_MIN_PEOPLE` (default 5) people, and the current week is held
back. Unticking the option deletes everything the user shared. Logic: `server/heatmap.ts`,
`src/heatmap/contribution.ts`.

## Where things are

| Path | What |
|---|---|
| `src/main.ts` | Map, trail colouring, popups, "My walks" panel |
| `src/trails/trails.ts` | Trail trust logic (confidence, freshness, warnings) |
| `src/walks/parse.ts` | GPX / TCX / FIT / .gz / Strava archive import |
| `src/walks/store.ts` | Walks saved in the browser (IndexedDB) |
| `server/` | API (Hono): Strava OAuth and proxy, heatmap. Runs on Node locally |
| `worker/`, `wrangler.jsonc`, `migrations/` | Cloudflare Worker entry, D1 storage and schema |
| `src/heatmap/` | Matching walks to trails and sharing them (browser side) |
| `public/data/picos.json` | Trail data, extracted from the original demo by `npm run extract-demo` |

## Checks

```sh
npm test          # parsers, heatmap rules, Strava OAuth and API (against a fake Strava)
npm run build     # typecheck + production build
```
