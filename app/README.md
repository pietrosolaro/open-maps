# OpenTrails web app

Hiking map of the whole world from live OpenStreetMap data. Trails are coloured by difficulty (SAC),
how well checked they are (number of edits), freshness (last edit) and popularity. Plan routes within
a difficulty limit, see the height profile and how far to trust each route, and export GPX or FIT.
Bring in your own walks from GPX/TCX/FIT files, your Strava archive, or by connecting Strava, and
send what you saw on the trail back to OpenStreetMap.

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
npx wrangler secret put STRAVA_CLIENT_ID      # optional, for "Connect with Strava"
npx wrangler secret put STRAVA_CLIENT_SECRET  # optional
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

## Map data services

All free public services, used directly from the browser. Fine for a beta; cache or self-host before
opening it to many people.

| What | Service | If it's down |
|---|---|---|
| Trails, peaks, huts | Postpass (Geofabrik), loaded in ~7 km squares, kept for a week in the browser | Overpass servers |
| Finding hikes | Postpass: paths, roads, places, signed routes and parks within 15 km (10 km where many paths are mapped, 20 km if little is found) | Error with retry |
| Who walks a trail | OpenStreetMap's public GPS tracks, at three spots per hike, two requests at a time | Shown as not checked |
| Edit counts, dates, history | OpenStreetMap API, only when a view needs them | Shown as unknown |
| Routes and heights | Valhalla (FOSSGIS) | Error with retry |
| Good places to run | Postpass: paths, water, parks, big roads and signed routes, scored in `src/run/`. An estimate, not a count of runners | Error with retry |
| Photos | Wikimedia Commons and Panoramax, only when scrolled to, kept for a week. Shown with author and licence | "Busy", with retry |
| Reviews | Mangrove, an open review service (CC BY 4.0). Signed with a key kept in the browser, so there's no account | Message |
| Place search | Nominatim, only on submit (its policy forbids search-as-you-type) | Error message |
| Base map / terrain | OpenFreeMap / Mapzen terrain tiles on AWS | Trails on a plain background |

"Checked" counts edits, not people: the number of different people is only known from a trail's full
history, which is loaded when you open it.

## Editing OpenStreetMap

Off until there's a client ID. Once, from any OpenStreetMap account:

1. Go to https://www.openstreetmap.org/oauth2/applications/new
2. Redirect URIs, one per line: the site's exact address (e.g. `https://pietrosolaro.github.io/open-maps/`)
   the Cloudflare address, and `http://127.0.0.1:5173/` for local work. Untick "Confidential application". Tick "Read user preferences" and
   "Modify the map".
3. Put the Client ID (public, not a secret) in `app/.env.production` as `VITE_OSM_CLIENT_ID=...` and rebuild.

People then sign in with their own OSM account, answer up to three questions about a trail they walked,
and approve the exact tag changes before they're sent. Nothing is edited automatically.

## Heatmap

Opt-in, under My walks, after signing in with OpenStreetMap (one account = one person). Each walk or
run is matched to paths in the browser after trimming 300–800 m off both ends; the server receives only
path ids, the ISO week, where the file came from, and a ~1 km start cell and 30-minute slot used to spot
groups. The browser sends its OSM login along so the server can ask OSM whose it is; the login isn't
stored, only a salted hash of the account id and the account's creation day.

The public map counts independent people per path, walkers and runners separately: groups count once,
accounts seen together twice are linked, a path needs `HEATMAP_MIN_PEOPLE` (default 5) people, accounts
count once they are `HEATMAP_MIN_ACCOUNT_DAYS` (default 30) old, and the current week is held back.
Unticking the option deletes everything the user shared.

Only uploaded files count, including someone's own Strava archive. Strava's API agreement forbids
pooling data from its API, so walks from Strava sign-in are never shared; the browser skips them and the
server rejects them. Logic: `server/heatmap.ts`, `server/osm.ts`, `src/heatmap/`.

## Where things are

| Path | What |
|---|---|
| `src/main.ts`, `src/map.ts` | Start-up, tabs and search; map style and layers |
| `src/find/` | Finding hikes: the area, its path network, round trips, evidence, share links, reports, offline |
| `src/ui/find.ts` | The main screens: ask, choose, one hike, invite, answer |
| `public/sw.js` | Opens the app and saved hikes with no signal (built version only) |
| `src/ui/` | The map tools' panels (hike, run, plan, walks), the T1 to T6 guide, photos, reviews and the trail check form |
| `src/osm/` | Loading trails, edit history, search, and writing edits |
| `src/trails/trails.ts` | Trail trust logic (difficulty, checked, freshness, warnings) |
| `src/trails/confidence.ts` | The score out of 10 for a difficulty rating, per trail and per route |
| `src/run/` | Scoring paths for running |
| `src/open/` | Open photos and reviews |
| `src/route/` | Route planning, heights, time, per-stretch difficulty and trust |
| `src/export/` | GPX and FIT course files |
| `src/walks/` | GPX / TCX / FIT / Strava import; walks saved in the browser (IndexedDB) |
| `src/heatmap/` | Matching walks to trails and sharing them (browser side) |
| `server/` | API (Hono): Strava OAuth and proxy, heatmap. Runs on Node locally |
| `worker/`, `wrangler.jsonc`, `migrations/` | Cloudflare Worker entry, D1 storage and schema |

## Checks

```sh
npm test          # map data, routing, exports, OSM edits, walk import, heatmap rules, Strava (all against fakes)
npm run build     # typecheck + production build
```
