# bargain-ranker

Daily/weekly job that finds bargains among **all active for-sale listings in Fayette and Madison counties, KY**:
pull every listing from RentCast, score each one with the Bargain Finder engine, rank, and write a CSV, a JSON and a
top-25 summary with links.

The scoring engine is **imported read-only** from `../extension/src/lib` (tsconfig/vitest alias `@engine/*`), so
fixes made there flow straight through. Nothing in `../extension` is edited or copied.


> **Compatibility:** this job was written against Bargain Finder 1.x scoring modules
> (`score`, `final`, comps, soils, and the Fayette PVA sales bundle). Those were removed
> in extension 2.0.0, which is a one-property investor tool. Path aliases now point at
> `../extension/src/lib`, but the ranker will not run against the current extension tree
> until those engine modules are restored or the ranker is updated.

## Run it

```bash
cd /workspace/real-estate/ranker
npm install                                  # once

npm run run:fixtures                         # whole pipeline on SYNTHETIC listings, no key, 0 RentCast requests
npm run plan                                 # circles, request estimates, budget left

# live (once a key exists)
mkdir -p ~/.config && printf 'RENTCAST_API_KEY=...\nRENTCAST_MONTHLY_LIMIT=50\nRENTCAST_BILLING_DAY=1\n' > ~/.config/bargain-ranker.env && chmod 600 ~/.config/bargain-ranker.env
scripts/run.sh full                          # complete pull of both counties (first run scores everything, ~30-40 min)
scripts/run.sh new                           # cheap delta: only listings first listed in the last 3 days (2 requests)
npx tsx src/cli.ts budget set 7              # sync the local ledger to the count shown on the RentCast dashboard

npm test                                     # 53 tests
```

`RENTCAST_BILLING_DAY` is the day of the month the RentCast plan renews (the request quota resets then).
Outputs land in `output/` (`latest.csv`, `latest.json`, `latest-summary.md`, plus dated copies); fixture runs write to
`output/fixtures/` and `state/fixtures/` so they can never be mistaken for live data.

## What it does

1. **Fetch**: `GET https://api.rentcast.io/v1/listings/sale?latitude&longitude&radius&status=Active&limit=500&offset=N`
   with header `X-Api-Key`. RentCast has no county filter, so there is one circle per county (Fayette 13.2 mi around
   38.0291,-84.4262; Madison 14.9 mi around 37.7236,-84.2670), each the smallest circle enclosing the Census TIGER county
   outline plus ~0.35 mi. `includeTotalCount=true` on the first page gives the exact total for the circle.
2. **Dedupe + normalize**: circles overlap (and RentCast can repeat a listing), so records are de-duplicated by RentCast id.
   Inactive, unpriced and coordinate-less records are dropped and counted.
3. **County filter**: point-in-polygon against the TIGER outlines in `data/counties.geojson`. Location wins over the
   record's county text; the record's FIPS only rescues points within 0.1 mi of the outline (the outline is generalized).
   Neighbors (Jessamine, Scott, Clark, Bourbon, Garrard...) caught by the circles are discarded.
4. **Score** with the engine: land checks (FEMA flood, USDA soils/septic, EPA, parcel, road frontage, Census ACS + FHFA,
   USGS/Open-Meteo slope), comps, `scoreListing`. Land checks go through the engine's own cache, persisted to
   `state/land-cache.json` (7-30 day TTLs), and a finished score is reused while price, status and days-on-market bucket
   are unchanged and it is under 7 days old, so reruns are nearly free. Slope is skipped under score 40, like the extension.
5. **Persist** `state/live/state.json`: first-seen, last-seen, price history, last score. A complete full pull marks
   listings that disappeared as delisted. A partial pull (budget ran out, error) or a `new` pull never delists anything.
6. **Rank + output**: score, then confidence, then price gap. Flags: `NEW` (first seen this run, not on the very first
   run), `CUT` (price below the last run's price), area-baseline-only, partial-data.

### Comps are location-only
`getComps` receives only `{lat, lon, county, propertyClass}`; nothing about the rest of the batch can reach it. Fayette
listings use the bundled Fayette PVA official sales within the engine's fixed 1 mile / 24 month window; Madison has no
official sales feed, so it uses the ACS+FHFA area baseline. Tests prove a listing scores identically alone, in a batch of
26, and in reverse order. Note the county is chosen by polygon, not by the engine's `countyHint` box, because that box
(lat 37.96-38.17, lon -84.66 to -84.37) misses the south and east edges of Fayette (the polygon spans lat 37.85-38.21,
lon -84.66 to -84.28).

## Known limits (read before trusting the ranking)
- **No Zestimate in RentCast data.** The Fayette PVA comps carry price but no square footage, so the engine's comp is a
  size-blind median sale price; without a Zestimate to bound it, those scores are capped at confidence `low`, and small
  cheap homes will look like bargains against the area median. Madison is area-baseline only (gap held to 35-65).
  Best next step: size-aware sold comps from RentCast `/v1/properties` (`lastSalePrice`, `lastSaleDate`,
  `squareFootage`, 500 records per request) for both counties. That needs its own request budget (see the report).
- RentCast has no listing URL. The link is a Zillow address lookup (`zillow.com/homes/<address>_rb/`); the MLS number
  is in the CSV.
- Fixtures are synthetic (real coordinates, invented listings and prices). No live result is claimed from them.
