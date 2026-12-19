# open-maps for iOS: plan

Status: draft for discussion. Nothing here is built yet.

## Where we start from

`index.html` is a Leaflet map of the Anillo de Picos. Each trail is an OpenStreetMap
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
| Health and fitness import | Apple Health workout routes on iOS. Strava and Google: see the constraints below |
| Export | GPX 1.1 (route and track), FIT course for Garmin/Wahoo/Coros, through the share sheet |
| Beta for me and friends | TestFlight |

## Constraints that change the plan

1. **Strava data can't feed a public heatmap.** Strava's API agreement only lets an app
   show a user their own Strava data, and forbids putting it into aggregate datasets
   or showing it to other users. So Strava can be **import my own activities** and
   **export a route to Strava**, never a heatmap source.
2. **There is no Google Health on iOS.** Google Fit's APIs are being shut down, and
   Health Connect runs only on Android, on the device. On iOS we'd only ever reach
   Google data through files the user exports. Leave it out until there's an Android
   app.
3. **Apple Health data needs explicit opt-in to be shared.** App Review guideline 5.1.3
   restricts passing on health and fitness data. Reading a user's workout routes to
   show them back is fine. Sending them to our heatmap needs a separate, explicit,
   revocable consent. The cleaner source is walks **recorded in our own app**
   (CoreLocation), with HealthKit import as an opt-in extra.
4. **OSM edits must be human and attributable.** Edits are made with the user's own
   OSM account (OAuth 2), one changeset per review, and the user confirms each edit.
   No automatic edits from heatmap data: OSM's automated-edits code of conduct
   forbids them. Raw tracks can optionally go to OSM's public GPS-trace store, which
   is the sanctioned route for tracks.
5. **OSM data is ODbL.** Our derived database (OSM ways plus counts) must be offered
   under ODbL if published. Our own counts can stay ours; the attribution text is
   required on the map.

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
- **One account, one device.** Sign in with Apple plus App Attest, so each account is
  bound to a real Apple device. Accounts are capped at one vote per segment per
  90 days.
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
- **New accounts start at zero weight.** An account's weight grows with age and walk
  count, so a fresh batch of accounts moves nothing.
- **Popularity never overrides difficulty.** The heatmap ranks routes only within the
  user's SAC limit and never hides the SAC or confidence warnings.

## Route planning: how to beat Komoot

- **Engine: Valhalla** (MIT). Its pedestrian costing already takes a SAC limit
  (`max_hiking_difficulty`), a preference for or against hills, and elevation. It runs
  offline on the phone from routing tiles, so routes work without signal.
- **Extra cost factors no one else has:** a penalty for low-confidence and stale ways
  (from the demo's edit history) and a bonus for heatmap popularity (within the SAC
  limit).
- **Multi-day plans:** split stages at refugios, with daily distance and ascent
  targets and a "call the guardian" reminder.
- **Map:** MapLibre Native (BSD) with Protomaps vector tiles (one offline file per
  region) plus a hillshade layer. Elevation profiles come from open DEM tiles
  (Copernicus GLO-30 or Mapzen terrain on AWS).
- **Navigation:** Ferrostar (BSD, built for Valhalla) for turn-by-turn and off-route
  alerts.

## Architecture

```
iOS app (SwiftUI)
 ├─ Map: MapLibre + offline PMTiles + hillshade
 ├─ Routing: Valhalla on the device (offline tiles) + our cost factors
 ├─ Recording: CoreLocation + CMPedometer; HealthKit import (opt-in)
 ├─ OSM: OAuth 2, read history, write changesets after user review
 ├─ Export: GPX 1.1 / FIT course → share sheet
 └─ Contribution: on-device map matching → trimmed segment counts → upload
Backend (small)
 ├─ Auth: Sign in with Apple + App Attest
 ├─ Postgres + PostGIS: segment counts, clusters, account weights
 ├─ Weekly job: independence clustering → k-anonymity → heatmap tiles
 └─ Tile hosting for the heatmap overlay and regional extracts
```

## Phases

| Phase | Scope | Rough effort |
|---|---|---|
| 0. Foundations | Xcode project (XcodeGen), MapLibre map of the Picos demo data, TestFlight pipeline | 1 week |
| 1. Plan and export | Valhalla routing with SAC limit, elevation profile, GPX/FIT export, offline region | 3–4 weeks |
| 2. Record and import | Record walks, HealthKit import, Strava import of the user's own activities, history | 2 weeks |
| 3. OSM loop | OSM login, post-walk questions, user-reviewed changesets | 2–3 weeks |
| 4. Heatmap | Backend, segment upload, independence clustering, weekly tiles | 3–4 weeks |
| 5. Trust-aware routing | Confidence, freshness and popularity in routing costs; multi-day hut plans | 2 weeks |

TestFlight can start at the end of phase 0. Friends join as **external testers** with
a public link (up to 10,000 people; the first build needs a short Beta App Review).

## What's needed from you

- An **Apple Developer Program** account ($99 a year), for TestFlight and the
  HealthKit and App Attest entitlements.
- **A Mac with Xcode** to build. The cloud session can write code but can't compile
  for iOS. Connecting your Mac to the session lets Claude build and run the simulator.
- **Strava API app** registration (free), once we reach phase 2.
- **Backend hosting** choice before phase 4.
