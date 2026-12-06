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
   - **Comps (Madison, and Fayette fallback):** recently sold listings visible on the current Zillow page, used only in the browser.
   - **Zestimate:** read from the page you are viewing.
   - **Area baseline:** Census ACS B25077 median home value for the block group, trended with the FHFA House Price Index (ZIP annual, then Lexington MSA or Kentucky quarterly).

2. **Gap** = (expected − list) / expected. A 0% gap maps to a base of 50, 15% under to 80, 25% under to 100.

3. **Land penalties** (proposed defaults): floodway −25, zone A/AE −15, shaded Zone X −5, slope ≥ 15% −12, slope 8–15% −6, septic very limited −15, somewhat limited −6, close serious EPA site −15, other nearby EPA site −8 (half that at 0.25–0.5 mi), no road frontage −12.

4. **Motivated-seller bonuses:** days on market > 1.5× / 2× the median of the current search (+5 / +8), price cuts (+3 each, +2 more if cuts total ≥ 10% of the original list, cap +10), keywords such as as-is, estate, auction, motivated (+5 once).

5. **Output:** a 0–100 score, high/medium/low confidence, a one-line reason, and a badge like `81 · 8% under comps · out of flood zone`. Map pins are green at 70+, yellow at 40–69, red below 40.

Weights and point values are starting defaults, not a fitted model. Tune them after using it on real listings.

## Data sources

All land and parcel calls go from the extension service worker to free public APIs. There is no backend, and **no Zillow listing data is sent to any server we run**.

- Fayette parcels: [LFUCG Parcel FeatureServer](https://services1.arcgis.com/Mg7DLdfYcSWIaDnu/arcgis/rest/services/Parcel/FeatureServer/0)
- Madison parcels: [County_Parcels MapServer layer 1](https://arcserver.madisoncountyky.us/arcgis/rest/services/County_Web_Maps/County_Parcels/MapServer/1) (~39k parcels)
- Fayette PVA sales: [fayettepva.com/sales-reports](https://fayettepva.com/sales-reports/) (see below)
- FEMA NFHL: `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28`
- USDA Soil Data Access, USGS EPQS/3DEP, EPA FRS / Envirofacts, Census Geocoder and ACS, FHFA HPI (bundled)

Responses are cached in `chrome.storage` and outgoing requests are rate-limited.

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
npm test              # vitest unit tests
npx playwright test   # loads packaged/ in Chrome, uses fixtures; tries live zillow.com
```

Live Zillow is often bot-walled from a datacenter. Fixture tests still cover badges, the side panel, and the map, and land checks use real public APIs for the fixture coordinates (212 Desha Rd in Fayette and a Richmond, Madison pin).
