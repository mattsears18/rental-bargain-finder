# Bargain Finder 2.4.0

Chrome extension (MV3, TypeScript, esbuild) for a real estate investor browsing Zillow. It answers one question about the
listing you have open: **what is the rent-to-price ratio, and does the deal work?** Personal use only.

Bulk ranking of many listings lives elsewhere (a separate rent-to-price report built from Redfin/Zillow data). This
extension keeps no lists, no saved listings, no maps, and does no background queues.

## What it shows

**Side panel**: only the property open in the active Zillow tab (a `/homedetails/` page, or the listing modal over a
search). Nothing open: "Open a listing on Zillow to see its numbers."

- Hero: rent-to-price ratio (big), 1% rule tag (pass ≥ 1.00%, near 0.80–0.99%, fail), est. monthly rent with its source,
  list price, FEMA flood zone, and an A–F investment grade driven by rent ratio and cash flow.
- **5-year hold** (right under the hero): expected 5-year IRR (big) with the conservative–optimistic range, total profit,
  equity multiple, average cash-on-cash, a profit breakdown bar (cash flow / loan paydown / appreciation), a
  conservative / expected / optimistic table, a collapsible year-by-year table, and the appreciation inputs with their
  source (e.g. `ZIP 40475: 10-yr 5.8%/yr, 5-yr 4.4%/yr, Zillow 1-yr forecast 1.6% → expected 4.1%`). You can set an offer
  price and an appreciation % for the property, or an appreciation % for all properties. The model and the per-ZIP
  appreciation data are documented in the repo's root README (`shared/`).
- Investor numbers: monthly cash flow, cash-on-cash, cap rate, gross yield, GRM, price per sqft (and per unit for
  multi-family), cash needed (down payment + closing), max offer that hits 1%, max offer that hits a target cash flow,
  and a monthly breakdown.
- Deal risks (that one property): flood zone, slope, EPA sites within 1 mile. Price signals: price cuts, days on market,
  list vs Zestimate. Soil and septic data are not used.
- Assumptions (saved in the browser): down %, rate, term, closing %, tax, insurance, vacancy, management,
  maintenance + capex, target cash flow, rent growth, expense growth, selling costs, hold years, appreciation override, and whether to start from the Zestimate (optimistic scenario by default).

**On-page card** on listing pages: rent ratio + 1% tag, est. rent + source, cash flow, cash-on-cash, cap rate, max offer
for 1%, one line like `5-yr IRR 14% (9%–18%)`, then the flood zone (red when high risk). Shadow DOM, re-injected after Zillow re-renders, floating fallback if
the price block is not found.

**Search pages**: a small rent-ratio pill on each card (`1.04% ✓`), from data already on the page (price + Rent
Zestimate). No network calls, no land checks, no pill when there is no rent. Cards below a **minimum rent ratio**
(default 0.90%, on by default, editable in Search results in the side panel) are hidden (`display: none` on the list
item so the grid reflows). Listings with no rent estimate are hidden too, unless you turn on “Show listings without a
rent estimate.” A sticky banner at the top of the results list shows `showing 7 of 41 on this page (min 0.90%)` with
**change** (opens the side panel) and **show all**. The filter re-applies when Zillow re-renders or paginates. Cards are hidden with an inline `display: none !important` (Zillow's own `!important` display utilities can beat a stylesheet class alone).

**Scan all pages** (2.4.0). The banner on a search page has a **Scan all pages** button (also in the side panel's "Scan all
pages" section). It asks Zillow's own search endpoint (`PUT /async-create-search-page-state`, the request the page itself
makes when you pan or paginate) for result pages 1..N of *the search you are looking at* (same region, map bounds,
filters and sort), one request at a time with a 1.4-2.6 s gap, using your logged-in session. It never clicks through
pages. Each listing is scored (Zillow Rent Zestimate or unit rents; homes with no Zillow rent get the census ACS median-rent
fallback, capped at 150 lookups per scan) and those at or above the minimum ratio appear in the panel, best ratio first, with
address, price, rent, ratio, monthly cash flow, HOA and a Zillow link. **Open here** shows that listing in the normal
single-property panel (with **Back to scan results**). Progress reads `Scanning page 3 of 20 · 123 scanned · 9 matched`
with **Stop**. Results are cached per search (region + bounds + filters) for 6 hours in `chrome.storage.local`, so
re-opening the same search, or changing the minimum ratio, does not re-fetch; a stopped or blocked scan resumes from the
next page. Limits: Zillow serves at most 20 pages (~41 each, ~820 listings) per search; if the search has more, the panel says
to zoom the map in or narrow the filters. HTTP 429/5xx are retried with backoff (4 s, 9 s, 20 s); a 403, captcha page or
sign-in wall pauses the scan, keeps what was found, and says so (clear the check on Zillow, then **Resume**). A full 20-page
scan takes roughly 45-60 seconds.

HOA dues (from `monthlyHoaFee`, `resoFacts.hoaFee` / `associationFee` with frequency, or the visible "HOA $X/mo" fact) are a monthly expense in cash flow, cap rate, cash-on-cash, IRR, profit, and the target-cash-flow max offer. The rent-to-price ratio and 1% max offer stay gross. A small HOA marker appears on the search pill when dues are known. Condos, townhomes, co-ops and TICs without a figure are marked "HOA unknown." An expandable Cash flow details block (collapsed by default, remembered) shows every line of the math on the card and in the side panel. Rents that look like a building-level Zestimate (above ~$4/sqft, or above 1% of price in a high-cost area) get a warning.

## Rent

Zillow Rent Zestimate (from the page data already loaded) is preferred; explicit per-unit rents are summed for
multi-family; a Rent Zestimate that is obviously one unit of a multi-unit building (under 0.4% of price) is multiplied
by the unit count. Only when Zillow has no rent does it fall back to the census-tract median gross rent (ACS B25064),
marked low confidence. (HUD Fair Market Rent needs an API token, so it is not used.)

## Data and requests

Zillow data never leaves the browser and the extension makes no extra Zillow requests. For the one open property it calls
public APIs: FEMA NFHL (flood), USGS 3DEP / Open-Meteo (slope), EPA FRS (nearby sites), US Census (geocoder + ACS rent).
It never works around Zillow's bot checks.

## Develop

```
npm install
npm test            # unit tests (vitest)
npm run sync        # copy shared/ into ../report/shared/ (a test fails if they differ)
npm run build       # packaged/ + bargain-finder.zip (manifest at the zip root)
npm run test:e2e    # Playwright against saved Zillow pages (headed under xvfb)
npm run test:live-apis
```

Load `packaged/` (or the unzipped zip) from `chrome://extensions` with Developer mode, then click Reload after updates.
Upgrading from 1.x clears the old saved-listing data and caches on first run; your assumptions are kept.
