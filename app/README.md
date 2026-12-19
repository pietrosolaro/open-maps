# OpenTrails web app

Map of the Picos de Europa trails from OpenStreetMap, coloured by difficulty (SAC), confidence
(how many people have edited them) and freshness (when they were last edited). You can bring in
your own walks from GPX/TCX/FIT files, your Strava archive, or by connecting Strava.

## Run it

```sh
cd app
npm install
cp .env.example .env   # add Strava credentials, optional
npm run dev            # web on http://localhost:5173, API on :8787
```

## Strava setup (optional)

1. Create an API application at https://www.strava.com/settings/api
2. Set **Authorization Callback Domain** to `localhost` (later: the real domain).
3. Put the Client ID and Client Secret in `app/.env`.

New Strava apps only allow **one connected athlete** (you) until Strava approves a capacity
increase. Ask Strava for more before inviting friends. Strava's rate limits are per app, shared by
every user, so the app fetches full-resolution tracks only when someone opens a walk.

Without Strava credentials you can still import your whole Strava history: Strava → Settings →
My Account → Download or Delete Your Account → Request your archive, then drop the ZIP on the app.

## Where things are

| Path | What |
|---|---|
| `src/main.ts` | Map, trail colouring, popups, "My walks" panel |
| `src/trails/trails.ts` | Trail trust logic (confidence, freshness, warnings) |
| `src/walks/parse.ts` | GPX / TCX / FIT / .gz / Strava archive import |
| `src/walks/store.ts` | Walks saved in the browser (IndexedDB) |
| `server/` | Strava OAuth and API proxy (Hono). Holds the client secret and tokens |
| `public/data/picos.json` | Trail data, extracted from the original demo by `npm run extract-demo` |

## Checks

```sh
npm test          # parsers, Strava OAuth and API (against a fake Strava)
npm run build     # typecheck + production build
```
