# Bargain Finder

A personal Chrome extension (Manifest V3, TypeScript) that scores Zillow listings in **Madison and Fayette Counties, Kentucky** while you browse. It adds a score badge to each search-result card, a side panel with the breakdown and land checks, and a map of the current results colored by score (with a heatmap toggle).

This is a side project for Matt Sears. It is not a product, and it is not legal advice.

## Load it in Chrome

1. Build (or use the already-built `packaged/` folder):

   ```bash
   npm install
   npm test
   npm run build
   ```

2. Open `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and choose the `packaged/` folder inside this repo.

Then open a Zillow search or listing in Lexington (Fayette) or Richmond (Madison). Click the extension icon to open the side panel.

A packaged zip of the unpacked extension lives at `bargain-finder.zip` in this folder after `npm run build` (the build script can create it; or zip the `packaged/` directory yourself).

## Investment score (rentals)

Bargain Finder also rates each listing as a rental, independently of the Bargain (buy-under-value) score.

- **Rent** is Zillow's rent Zestimate when the search or detail page includes one. If it is missing, the extension uses ACS median gross rent for the census tract (HUD Fair Market Rent needs an API token, so it is not used). For a multi-family, per-unit rents are summed when the page lists them; a rent Zestimate that is clearly one unit on a multi-unit building is multiplied by the unit count.
- Each row shows **est. monthly rent and source**, the **rent-to-price ratio** as a visible percentage (e.g. `1.12%`), a **1% rule** tag (pass if monthly rent / price is at least 1.00%, near if 0.80–0.99%, otherwise fail), **gross yield** (annual rent / price), and an estimated **monthly cash flow**.
- Cash flow is rent minus property tax (the listing's tax or ~0.9% of price in KY), insurance (~0.5%/yr of price), 8% vacancy, 8% management, 5% maintenance, and P&I at 25% down, 30 years, 7%. Those assumptions are under **Investment assumptions** in the side panel and can be changed; scores are then recomputed without redoing land checks.
- **Sort** in Top scored and in This page's search list is one click: Bargain score, Investment score, **Rent-to-price**, or Cash flow. Listings with no rent estimate sort last on the investment sorts. **Meets 1% rule** keeps only pass rows.
- On a Zillow **listing detail** page, a compact Bargain Finder card is injected under the price line (shadow DOM, so Zillow's CSS will not restyle it). It shows the Bargain badge (Quick vs final), Investment score, rent, ratio and 1% tag, cash flow, expected price vs list, and the top three score factors, plus a Details link that opens the side panel. If the price block is not on the page, the card floats in the corner instead of breaking the page.

## How the score works

The score is 0–100. Higher means a better bargain after land problems and seller signals.

1. **Expected price** is a weighted blend of whatever is available, then renormalized:

   | Sources | Comps | Zestimate | Area baseline |
   | --- | --- | --- | --- |
   | All three | 0.50 | 0.30 | 0.20 |
   | Comps + Zestimate | 0.65 | 0.35 | — |
   | Comps + baseline | 0.70 | — | 0.30 |
   | Zestimate + baseline | — | 0.60 | 0.40 |
   | One source | 1.00 on that source | | |

   - **Comps (Fayette):** official Fayette PVA 2026 sale prices bundled in the extension, joined to the LFUCG parcel layer on `PVANUM`, within about 1 mile and 24 months, same property class. Median sale price is used for homes (weekly reports do not include living area). Land uses $/acre when acreage is known; commercial uses $/sqft when present. Deeds marked Multiple Properties are excluded from the median.
   - **Comps:** Fayette PVA official sales near the property. Madison County has no official sales feed, so Madison listings use the Zestimate and the area baseline only. Sold listings that happen to be on the Zillow page are deliberately **not** used: they changed a property's score when the map moved.
   - **Zestimate:** read from the page you are viewing.
   - **Area baseline:** ACS 5-year B25077 median home value (block group from api.census.gov when its keyless quota allows, otherwise the tract from Esri's keyless Living Atlas copy), trended with the FHFA House Price Index (ZIP annual, then Lexington MSA or Kentucky quarterly). When the baseline is the *only* source, the base score is held between 35 and 65 because a tract median says little about one home.

2. **Gap** = (expected − list) / expected. A 0% gap maps to a base of 50, 15% under to 80, 25% under to 100.

3. **Land penalties** (proposed defaults): floodway −25, zone A/AE −15, shaded Zone X −5, slope ≥ 15% −12, slope 8–15% −6, septic very limited −15, somewhat limited −6, close serious EPA site −15, other nearby EPA site −8 (half that at 0.25–0.5 mi), no road frontage −12.

4. **Motivated-seller bonuses:** days on market > 1.5× / 2× a fixed 35-day area median (+5 / +8), price cuts (+3 each, +2 more if cuts total ≥ 10% of the original list, cap +10), keywords such as as-is, estate, auction, motivated (+5 once).

5. **Output:** a 0–100 score, high/medium/low confidence, a one-line reason, and a badge like `81 · 8% under comps · out of flood zone`. Map pins are green at 70+, yellow at 40–69, red below 40. A `~` before the number means low confidence. A grey “No score · not enough data” badge means no price source was available for that listing (nothing is left “Scoring…” forever). The side panel shows a spinner and a short progress line (for example “Scoring 9 of 15…”, then land and slope counts) while any listing’s score or land check is still running, and hides it when everything has finished or failed.

Weights and point values are starting defaults, not a fitted model. Tune them after using it on real listings.

### A score never depends on what else is in view

A listing's score is a function of that listing's own fields (price, Zestimate, size, days on market, price cuts, description), its location (Fayette PVA comps, parcel, flood, soils, slope, EPA, frontage, ACS/FHFA baseline) and nothing else. There is no viewport median, no sibling comps, no ranking against the other cards. Zooming or panning the map cannot change a score (`tests/unit/stability.test.ts` proves it on real Zillow pages with different sibling sets).

- **Provisional vs final.** A badge appears as soon as comps and the Zestimate are in, before the land checks finish. Until then it is dimmed, dashed and italic with a “· checking…” tail, and the side panel shows its spinner. It turns solid once flood, soils, parcel, EPA, frontage and slope have all finished or failed.
- **Final scores are kept and reused.** When all checks finish cleanly the final score and its land data are stored per listing. Coming back to the listing, in any view, re-uses that score. It is recomputed only if the price, the listing status or the days-on-market bucket changes, if a detail page adds a description, or if the stored result is more than 7 days old. A check that failed (a public service was down) is retried after 10 minutes instead of being kept.
- **Slope is skipped for listings scoring under 40** (a steep lot can only lower a score that is already low), except for the listing you are viewing, which always gets it.

## Top scored view

The side panel has two tabs: **This page** (the current listing or search) and **Top scored** (everything Bargain Finder has scored, ranked, from all your browsing).

- Every scored listing in Fayette or Madison County is saved: zpid, address, city, ZIP, county, type, Zillow home type, beds, baths, list and expected price, gap, score, confidence, reason, lat/lon, Zillow link, first seen, last seen, and whether the score is final. Also kept for export: flood zone / flood-hazard-area / floodway, slope, soil and septic rating, nearest EPA site, road frontage, parcel ID, Zestimate, size, days on market, and every list price this browser has seen (price history). About 500–700 bytes each, capped at 10,000 (the least recently seen are dropped first), stored in `chrome.storage.local` with the `unlimitedStorage` permission (a full store is a few MB; no database or backend is needed).
- **Filters always search the whole saved dataset**, never just the Zillow results currently on screen. They mirror Zillow's: property type (house, townhome, condo, multi-family, land, manufactured; none ticked = all), county, city, ZIP (one or several, comma-separated), min/max price, minimum beds, minimum baths, lot size min/max (acres) and days on Zillow (1 day up to 36 months). A bound on something a record doesn't have (for example beds on a lot, or beds on a listing saved before beds were recorded) excludes it, as Zillow's own filters do. Days on Zillow keeps counting after the listing was last seen. The filter state is saved and restored when you reopen the panel.
- **Match Zillow filters** reads the Zillow search open in your browser (the active Zillow tab, else the most recently used) and copies its filters into these: price, beds, baths, lot size (square feet converted to acres), days on Zillow, the property types switched on, and the location (city, ZIP or Fayette/Madison County from the search term, or from the URL path such as `/lexington-ky/`). It parses the `searchQueryState` JSON in the page's address; it does not contact Zillow. Anything it can't carry over (a map-area search, a city outside Kentucky, a "recently sold" search) is listed in the note beside the button.
- Rows show the score badge, address, price, gap, beds/baths/size/lot/days on Zillow, city and ZIP, reason and a Zillow link. A **Quick** score (land and slope checks still running, or not yet opened) is never presented as a finished score: the badge is a hollow dashed outline reading “~100 Quick” (on Zillow cards, with a spinner and “checking…”), the side-panel ring and list pills are the same hollow “~100” with a Quick label, and map pins are hollow dashed circles. A tooltip explains it is price-and-value only and will change after flood, soil, parcel and slope checks and after opening the listing. Finished scores keep the solid color badge. In Top scored and on This page, finished scores rank above Quick scores, so a quick 100 does not sit above a finished 70. A map shows the top 100 of what matches.
- Land and slope checks keep running in the background until every scorable listing the panel knows about has a final score — including listings no longer on the current Zillow page. The queue is saved and resumed if Chrome puts the service worker to sleep, and a leftover “running” check is retried instead of getting stuck as a Quick badge. A listing not seen for 7+ days is **stale**: hidden by default, shown with the “Show stale” checkbox.
- **Export CSV / Export JSON** download *every* saved listing (filters and the stale toggle are ignored), best score first. CSV columns: zpid, address, county, type, status, list_price, expected_price, gap_pct, score, confidence, final, reason, city, zip, home_type, beds, baths, zestimate, sqft, acres, days_on_market, flood_zone, in_flood_hazard_area, floodway, slope_pct, soil, septic_rating, epa_sites_nearby, epa_nearest_mi, epa_nearest_name, road_frontage, parcel_id, lat, lon, zillow_url, first_seen, last_seen, price_history (`2026-12-01:260000 | 2026-12-05:250000`). Text cells that start with `=`, `+`, `-` or `@` get a leading `'` so spreadsheets don't run them as formulas. The JSON has the same fields in a `{format, version, exportedAt, count, listings}` envelope. Both are plain Blob downloads from the panel (no `downloads` permission, nothing leaves the browser).
- **Import JSON…** reads a file exported by this extension (CSV can't be imported) and merges it into what is saved: new listings are added; for a listing already saved, the more recently seen record wins its score fields and fills in any detail the other lacks, `firstSeen` is the earliest of the two, and price histories are combined. Importing the same file twice changes nothing. Malformed records are skipped, links are forced to zillow.com, and the dataset is trimmed to the 10,000 most recently seen. Imported scores are shown as saved; when you next see the listing on Zillow it is scored again if its price, status or days-on-market bucket changed or the stored score is over 7 days old.
- “Clear saved listings…” (two clicks) deletes the saved dataset and the stored final scores.
- County comes from the parcel record when the land check has run, otherwise from a bounding box. Listings outside both counties, sold and rental results are not saved.

### Scoring the whole map, not just the cards on screen

Zillow's map and list data holds more listings than the ~9–15 cards that are rendered at once. The extension reads, never requests:

1. the embedded page data (`__NEXT_DATA__`, ~41 list results), and
2. the search responses the page itself receives when you pan, zoom or change filters (`async-create-search-page-state`: `mapResults` and `listResults`). A small listener in the page copies each of those response bodies to the extension. It does not make, repeat, alter or block any request, and it does not paginate or crawl.

Zoom the map out over a county and every listing Zillow sends is scored and saved. They are queued best-first: quick scores need no network; land checks run two at a time with a per-host delay, results cached for 7 days per coordinate, an automatic back-off when several public services fail in a row, and the side-panel progress line (“Scoring 120 of 480…”, then “Checking land…”, “Checking slope…”) shows where it is. Hundreds of listings take minutes, not seconds; browsing can continue meanwhile.

## Data sources

All land and parcel calls go from the extension service worker to free public APIs. There is no backend, and **no Zillow listing data is sent to any server we run**.

- Fayette parcels: [LFUCG Parcel FeatureServer](https://services1.arcgis.com/Mg7DLdfYcSWIaDnu/arcgis/rest/services/Parcel/FeatureServer/0)
- Madison parcels: [County_Parcels MapServer layer 1](https://arcserver.madisoncountyky.us/arcgis/rest/services/County_Web_Maps/County_Parcels/MapServer/1) (~39k parcels)
- Fayette PVA sales: [fayettepva.com/sales-reports](https://fayettepva.com/sales-reports/) (see below)
- FEMA NFHL: `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28`
- USDA Soil Data Access, EPA FRS / Envirofacts, Census Geocoder, FHFA HPI (bundled)
- **Slope:** USGS 3DEP ImageServer `getSamples` (1 m lidar DEM, five points in one request, retried with backoff), falling back to Open-Meteo elevation (90 m DEM) when 3DEP is down. The old EPQS endpoint was dropped: it returned “Endpoint request timed out” and the extension aborted it. A circuit breaker skips 3DEP for two minutes after two failures. The panel shows which source was used.
- **Road frontage:** Census TIGERweb local roads (layer 8) queried around the parcel boundary (vertices and edge midpoints, 30 m). Overpass was dropped because its public servers time out or return empty. Frontage only counts as “No” when the parcel polygon was available; otherwise it is left out of the score.
- **ACS:** `api.census.gov` (keyless: about 500 requests per IP per day, then it redirects to “missing key”) with Esri's keyless ACS layer as the fallback.

Responses are cached in `chrome.storage` and outgoing requests are rate-limited per host.

### How scoring stays polite to the APIs

Cards are scored in three phases so badges appear fast and 40 cards do not hammer anything:

1. **Phase 1, no network:** bundled Fayette sales (or on-page solds) plus Zillow's own Zestimate give the badge immediately.
2. **Phase 2, land checks** for the current listing first, then the rest in page order, two at a time, throttled per host and cached for 7 days per coordinate (ACS cached per tract). Listings that had no phase-1 score go first.
3. **Phase 3, slope** runs last at one at a time so a slow elevation service never delays a badge.

If a service is down the panel says which checks were unavailable and offers **Retry unavailable checks**; the score simply ignores them. Errors are never shown as the main UI.

## How the extension reads Zillow

Prefer the page's embedded JSON, fall back to the DOM (see `src/content/adapter.ts`, tested against real captured pages):

- **Search pages:** `__NEXT_DATA__ → props.pageProps.searchPageState.cat1.searchResults.listResults` has every listing in the first render (about 41) with `zpid`, `latLong`, `unformattedPrice`, `zestimate`, `daysOnZillow`, `priceChange`, lot size. Only about nine cards are in the DOM at first; the rest render as you scroll.
- **Cards:** each `article#zpid_N` carries `data-hdp-srp-context` (URL-encoded JSON `homeInfo`), so badges match by zpid and cards read their own data after pagination or a map pan, when the embedded JSON is stale. The JSON is trusted only for the URL it was rendered for.
- **Detail pages:** `__NEXT_DATA__ → componentProps.gdpClientCache` (a JSON string) → `property`; price history comes from the Price history table in the DOM when it has rendered.
- A debounced MutationObserver re-attaches badges when Zillow re-renders cards.

## Fayette PVA sales bundle

`src/data/fayette-sales.json` is built from the weekly residential PDFs and the year-to-date land, commercial, and multifamily reports. Each sale row is parsed from the `http://www.fayettepva.com/pva_id/{id}` hyperlink plus the price on the same row — parcel IDs are not text-scraped from the table, and the qPublic lookup is not scraped. That id joins to GIS field `PVANUM`. The YTD Sales Index is skipped (PARIDs, no prices).

The December 5, 2026 build has 4,749 unique 2026 year-to-date sales (plus the Dec 30, 2025 overlap week) and 4,733 GIS matches (99.7%). About 2% of sales in earlier join tests had no current polygon; those prices are kept. One deed can cover several parcels.

Refresh after new weekly PDFs are posted:

```bash
python3 scripts/refresh-fayette-sales.py --download
npm run build
```

PDF layouts can change; if a new report parses badly, add a fixture and adjust `scripts/refresh-fayette-sales.py`.

The PVA describes the reports as informational, not official. The site footer is “© Fayette County PVA. All rights reserved.” `robots.txt` allows the reports, and nothing explicitly forbids reuse, but **notify the Fayette County PVA before shipping a product**.

Madison County still has no free bulk sales file. An open-records request to the Madison PVA is the path to official comps there.

## Terms (read this)

Zillow’s terms prohibit scraping and reusing its data. This extension reads only what is already on the page you are viewing, uses it in your browser, and never uploads Zillow listing data to a server we run. Local cache of land-data responses (and ephemeral on-page reads) stays on your machine. That is a common gray area, not a clean legal green light. Keep the extension unpacked and personal until that is reviewed. Do not list it on the Chrome Web Store without that review.

## Project layout

- `src/lib/score.ts` — pure scoring math, unit-tested
- `src/lib/comps/` — pluggable comps (`fayette-pva`, `zillow-on-page`)
- `src/lib/land/` — FEMA, USDA, USGS, EPA, Census, parcels, road frontage
- `src/content/` — Zillow adapter and badge injection (site adapters can be added later)
- `src/panel/` — side panel and Leaflet map
- `src/data/` — bundled Fayette sales and FHFA HPI
- `packaged/` — rebuildable unpacked extension (this folder name is safe to wipe and rebuild)
- `screenshots-qa/` — Playwright screenshots

## Tests

```bash
npm test               # vitest: scoring, comps, FHFA, and the adapter on REAL captured Zillow pages
npm run test:live-apis # real public APIs (slope, frontage, parcels, flood, soils, ACS) at real coordinates
npm run test:e2e       # loads packaged/ in Playwright Chromium and replays the real captured Zillow HTML
npm run test:live      # live zillow.com through the extension (slow: loads are spaced out)
```

- `fixtures/live/*.html` are real zillow.com server responses (Lexington and Richmond searches, one detail page each), captured on 2026-12-05. The earlier hand-made fixtures were deleted.
- `test:live` needs a display (it runs under `xvfb-run`) and uses a fresh browser profile. Zillow's PerimeterX protection rate-limits repeated loads from one IP (HTTP 403 “Access to this page has been denied”, or a “Press & Hold” check). The test waits and retries, records any block in `screenshots-qa/live-report.json`, and skips rather than passing falsely. It never tries to solve or evade the check.

## Verification status (2026-12-05)

Verified on **live zillow.com** (Playwright Chromium with this extension loaded, fresh profile):

- Lexington search: 15 rendered cards after scrolling, 15 badges, 15 scored. Map plotted all 41 listings from the results, and the heatmap canvas rendered.
- Richmond search: 15 cards, 15 badges, 13 scored and 2 still finishing land checks when sampled. Map plotted 41 listings, with the heatmap.
- Lexington detail page (107 Loch Lomond Dr): the side panel showed the real price, comps, days on Zillow, flood, soils, slope (Open-Meteo fallback), EPA sites, frontage (Loch Lomond Dr) and the parcel.
- An earlier probe saw badges on all 41 Lexington cards after scrolling to the end of the list.

- Richmond detail page (115 Canterbury Rd): the side panel showed list price $200,000, Zestimate, area baseline, Days on Zillow 3, flood X, soils, slope 1.6% (USGS 3DEP 1 m), frontage (Canterbury Spr), and the Madison parcel 093A-0003-0032 with zoning RC-1. This run found and fixed two bugs: a bogus original list price parsed from the history table, and missing days on market.

Verified only on **real captured Zillow HTML** (`fixtures/live/`), not live:

- Badge re-attach after Zillow wipes them, and badges on new cards after a pan or page change.

Why: Zillow's pagination and map-pan requests trigger a "Press & Hold" bot check for an automated browser, and repeated loads from this datacenter IP get 403s. The tests do not solve or evade that check. In your own Chrome these flows are normal browsing.

Details are in `screenshots-qa/live-report-lexington.json` and `live-report-richmond.json`.
