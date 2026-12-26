# OpenTrails: plan

> **Find a good hike anywhere, and know what you're getting into.** Free, and kept honest by the
> people who walk it.

OpenTrails is a front end for OpenStreetMap plus the thing OpenStreetMap doesn't have: an open
record of how well proven each hike is. It's for the whole world, not one region.

## The first version (built)

1. **Ask:** a place, how long, how hard.
2. **Choose:** up to five complete round trips, each marked *Well proven*, *Some evidence* or *Unknown*.
3. **Invite:** a link carries the whole hike. Friends need no account. The link never carries our
   verdict; it's worked out again when opened, so a link can't claim a bad route is well proven.
4. **Go:** the hike and its map are saved for use with no signal. This is always free, for safety.
5. **Answer:** "Was it like we said?" Published answers go to Mangrove, an open review service.

### How a hike is judged

| Sign | Points |
|---|---|
| Two or more people shared public GPS tracks at three spots on the way out (one person: 1) | 2 |
| Signed hiking routes cover 70% of the trail (35%: 1) | 2 |
| 70% of the trail has a difficulty rating | 1 |
| 60% was edited in the last 4 years, and more than once | 1 |

Well proven needs 4 points, including full marks for GPS tracks or signs. Some evidence needs 2.
One reported problem in the last year takes "well proven" away. Good reports never add points, because
we can't yet tell whether they come from different people. Closed or unmapped parts make it Unknown.
We never call a hike safe.

### Known limits

- Hikes only go to places mapped in OpenStreetMap, by paths mapped there. Some areas give few or none.
- Checked against 24 places with a famous hike: 19 show it in the top five. Missing: Cat Bells,
  Bariloche's refuges, Ninh Binh's Lying Dragon, Innsbruck and Rio.
- Walks that end somewhere else (village to village) aren't offered yet.
- No weather, closures or landslide data. Snow is a rough guess from height, latitude and season.
- Nobody pools who shares, joins or answers yet: that needs the server (Cloudflare).

## Next

- Pool answers and count shared hikes on the server; publish them as open data with an open API.
- Earn it or pay it: finding hikes, warnings and the map for your hike stay free. Extras (whole
  regions offline, trips over several days, watch sync, alerts) are earned by reporting on hikes or
  bringing friends who report, or paid for. Not before people come back on their own.
- Runs the same way. The heatmap, Strava and the iOS app are paused.
- Pick a name (OpenTrails is already a data format and a New Zealand app) and a licence.

---

# Earlier plan: map tools, heatmap and iOS

Status: built in `app/`: worldwide trail map, route planning with a difficulty limit, GPX/FIT export,
walk import, opt-in heatmap, and OpenStreetMap editing. Waiting on accounts only the owner can create:
an OSM app ID (editing), a Strava app and Cloudflare (Strava sign-in and heatmap). iOS app last.

OpenTrails starts as a **web app** and becomes an iOS app by wrapping the same code
(Capacitor), which adds Apple Health and TestFlight. See "Web first" below.

## Where we start from

The original demo (`anillo-picos-demo.html`) is a Leaflet map of the Anillo de Picos. Each trail is an OpenStreetMap
(OSM) way, coloured by SAC difficulty, by **confidence** (how many people have edited
it) or by **freshness** (how long since the last edit). Tapping a trail shows its full
edit history. Refugios and peaks are overlaid.

That trust layer (how far you can rely on this trail's data) is the idea the app is
built around. Komoot doesn't show it. The app should keep it at the centre.

## What we're building

| Want | What it means in practice |
|---|---|
| Route planning better than Komoot | Routing on OSM that respects SAC limits, data confidence and freshness, plus multi-day hut-to-hut plans, offline |
| Read and write OSM | Read: vector tiles plus live OSM API for detail and history. Write: small edits made under each user's own OSM account |
| Feedback loop | After a walk, ask 2–3 quick questions about the ways walked ("still SAC T3?", "surface?", "path visible?") and turn the answers into OSM edits the user reviews |
| Anonymous heatmap | Count walks per OSM way segment (not raw GPS), with privacy and anti-manipulation rules (below) |
| Health and fitness import | **Strava and Apple Health first.** Apple Health is the hub on iOS (most watches sync to it). GPX/FIT file upload covers devices that don't send routes to Health. Strava and Google: see the constraints below |
| Export | GPX 1.1 (route and track), FIT course for Garmin/Wahoo/Coros, through the share sheet |
| Beta for me and friends | TestFlight |

## Constraints that change the plan

1. **Strava data and the heatmap.** Strava's API agreement only lets an app show a user
   their own Strava data, and forbids putting it into aggregate datasets or showing it to
   other users. So Strava sign-in only fills a person's own list, and the heatmap is fed by
   files people upload: GPX/TCX/FIT, or their own Strava archive ZIP. Both the browser and the
   server refuse to share anything that came through Strava's API, and every shared walk
   records its source.
2. **There is no Google Health on iOS.** Google Fit's APIs are being shut down, and
   Health Connect runs only on Android, on the device. On iOS we'd only ever reach
   Google data through files the user exports. Leave it out until there's an Android
   app.
3. **Apple Health is the main data source, with one consent switch.** Users won't
   record walks in a new app, so we read hiking and walking workout routes from Apple
   Health. App Review guideline 5.1.3 means sending them to the heatmap needs a
   separate, revocable opt-in: one toggle at onboarding ("add my walks to the
   anonymous heatmap").
   **Not every watch sends its GPS route to Health.** Apple Watch does. Garmin Connect
   reportedly writes the workout but not the route, and COROS doesn't say. To check
   with a real hike before relying on it: Health → Browse → Activity → Workouts →
   open the workout → is there a map? Garmin's own Activity API has stopped approving
   new developers (paused since autumn 2026), so for Garmin and COROS the fallback is
   GPX/FIT file upload, which every device can export.
4. **OSM edits must be human and attributable.** Edits are made with the user's own
   OSM account (OAuth 2), one changeset per review, and the user confirms each edit.
   No automatic edits from heatmap data: OSM's automated-edits code of conduct
   forbids them. Raw tracks can optionally go to OSM's public GPS-trace store, which
   is the sanctioned route for tracks.
5. **OSM data is ODbL.** Our derived database (OSM ways plus counts) must be offered
   under ODbL if published. Our own counts can stay ours; the attribution text is
   required on the map.

## Popularity before there are users

There is no open equivalent of Strava's heatmap, and we don't copy or scrape it. Until enough people
share walks, Popular shows official marked routes from OpenStreetMap, and Run estimates good running
paths from the map (traffic, water, greenery, signed routes, how far paths connect). Both are
labelled as what they are, never as people counts. Checked on 21 well-known running spots: 17 were rated
well and listed near the top before any tuning; beaches, split lakesides and promenades mapped as
pavements were then fixed. Known miss: Bondi's coastal path.

OpenStreetMap's public GPS traces are a possible third source. Coverage is very uneven (checked in
six places: from 140 points in Bắc Ninh to over 20,000 in Hanoi, Zermatt, Sa Pa and London), and often comes
from only a few dozen tracks, so it can't stand in for popularity on its own.

## Reviews and photos

Only open services: reviews live on Mangrove, photos on Wikimedia Commons and Panoramax. We store
nothing, so what people add belongs to everyone. Reviews never change a difficulty rating or a
confidence score.

## Heatmap: privacy and anti-manipulation

The risk is two-sided: a heatmap can reveal where people live (as Strava's did), and
someone can fake popularity to send hikers onto a dangerous line.

**Privacy**
- Match each track onto OSM ways on the device and upload only `(way segment, week)`
  counts. No raw coordinates, no timestamps finer than a week.
- Trim a random 300–800 m off each end of a track before matching, plus user-set
  privacy zones (home, work).
- A segment appears only once **k ≥ 5 distinct, independent contributors** have walked
  it. Publish once a week, never in real time.

**Contributors must be independent ("users not related")**

We can't prove two accounts are strangers. We can make faking popularity expensive and
count groups once:
- **One account, one person.** On the web, contributors sign in with OpenStreetMap; the
  server keeps only a salted hash of the account. On iOS, Sign in with Apple plus App Attest
  can bind each account to a real device. Each account counts once per trail.
- **People walking together count as one.** Tracks that start within ~15 minutes and
  ~500 m of each other and overlap more than 70% are clustered on the server. A
  cluster counts as one contributor. This also collapses a group of friends
  (legitimate) and a coordinated fake group (not).
- **Linked accounts count as one.** Accounts that often appear in the same cluster are
  linked over time, and a linked set counts as one contributor everywhere.
- **The track must look physically real.** Speed and elevation must be plausible for
  walking, the GPS noise must look like a real receiver, and the step count from
  CMPedometer must roughly match the distance. A track that fails is dropped
  silently.
- **New accounts don't count yet.** Built: an account's walks count once the account is 30
  days old. Later: weight that grows with walk count.
- **Popularity never overrides difficulty.** The heatmap ranks routes only within the
  user's SAC limit and never hides the SAC or confidence warnings.

## Route planning: how to beat Komoot

- **Engine: Valhalla** (MIT). Its pedestrian costing already takes a SAC limit
  (`max_hiking_difficulty`), a preference for or against hills, and elevation. It can
  later run offline from routing tiles, so routes work without signal.
- **Extra cost factors no one else has:** a penalty for low-confidence and stale ways
  (from the demo's edit history) and a bonus for heatmap popularity (within the SAC
  limit).
- **Multi-day plans:** split stages at refugios, with daily distance and ascent
  targets and a "call the guardian" reminder.
- **Map:** MapLibre GL JS (BSD) with Protomaps vector tiles (one offline file per
  region) plus a hillshade layer. Elevation profiles come from open DEM tiles
  (Copernicus GLO-30 or Mapzen terrain on AWS).
- **Navigation (iOS, later):** Ferrostar (BSD, built for Valhalla) for turn-by-turn and
  off-route alerts.

## Architecture

```
Web app (Vite + TypeScript), wrapped for iOS with Capacitor
 ├─ Map: MapLibre GL JS + PMTiles + hillshade (offline on iOS)
 ├─ Routing: Valhalla (server first, WebAssembly/offline later) + our cost factors
 ├─ Walks in: GPX/FIT upload (web); Apple Health import + heatmap opt-in (iOS)
 ├─ OSM: OAuth 2, read history, write changesets after user review
 ├─ Export: GPX 1.1 / FIT course → share sheet
 └─ Contribution: on-device map matching → trimmed segment counts → upload
Backend (small)
 ├─ Auth: Sign in with Apple + App Attest
 ├─ Postgres + PostGIS: segment counts, clusters, account weights
 ├─ Weekly job: independence clustering → k-anonymity → heatmap tiles
 └─ Tile hosting for the heatmap overlay and regional extracts
```

## Web first

Start as a web app, then wrap it for iOS:
- **It can be built and tested here.** The cloud session can run and test a web app end
  to end. It can't build iOS.
- **Route planning is a big-screen job.** Komoot users mostly plan on a laptop and walk
  with the phone.
- **Most of the features work in a browser:** the MapLibre map, Valhalla routing,
  GPX/FIT import and export, OSM login and edits, and the heatmap view.
- **Only the iOS wrapper can do Apple Health and background GPS.** Wrapping the same
  code with Capacitor (one codebase) adds HealthKit, offline maps and TestFlight later.
  Until then, the heatmap is fed by GPX/FIT uploads.

## Phases

| Phase | Scope | Status |
|---|---|---|
| 0. Web foundations | Worldwide trail map with difficulty, checked, freshness and popularity | done |
| 1. Strava, 80/20 | Strava sign-in, import of walks and runs (API, archive, files), opt-in heatmap from uploaded files, Cloudflare deploy | done, not yet deployed |
| 2. Plan and export (in depth) | Routing with SAC limit, stages between huts, elevation profile, GPX/FIT export | done |
| 3. OSM loop (in depth) | OSM login, post-walk questions, user-reviewed changesets | built, needs an OSM client ID |
| 4. Trust-aware routing | Now: each route shows its trust score and the best-checked alternative is marked. Later: confidence, freshness and popularity inside the routing engine's costs, which needs our own Valhalla server | partly done |
| 5. iOS app (last) | Capacitor build, Apple Health import with heatmap opt-in, offline regions, TestFlight | |

## TestFlight

TestFlight is Apple's beta channel. We upload a build, Apple reviews the first one
(about a day), and friends install it through a public link and the TestFlight app.
It takes up to 10,000 testers, and each build expires after 90 days. It's needed only
from phase 5.

## What's needed from you

- **Editing and heatmap sign-in:** register an OSM app and share its (public) client ID.
- **Heatmap:** a Cloudflare account. **Strava sign-in (optional):** a Strava API app.
- **Phase 5:** an Apple Developer Program account ($99 a year) and a Mac with Xcode.
- **A test:** after your next Garmin hike, check whether the route shows up in Apple
  Health.
