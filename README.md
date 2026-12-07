# rental-bargain-finder

Matt Sears's tools for finding investment property in **Fayette and Madison Counties, Kentucky**.

Personal software. Not a product, and not investment, legal, or appraisal advice.

## Where things live

| Path | What |
| --- | --- |
| [`extension/`](extension/) | **Bargain Finder** (Chrome extension, v2.2.0). Open a Zillow listing to see rent-to-price ratio, the 1% rule tag, estimated rent, cash flow, flood zone, and a modeled 5-year buy-and-rent return (IRR). Install via **Load unpacked** in `chrome://extensions` after building (`cd extension && npm install && npm run build`, then load the `packaged/` folder). See that folder's README. |
| [`report/`](report/) | **5-year return and rent-to-price report** — every active for-sale listing in those two counties, ranked by modeled 5-year IRR (rent-to-price ratio still sortable), with filters and source-attributed rent estimates. The CSV, the page, and the scripts that rebuild the data all live here. Hosted on GitHub Pages. |
| [`ranker/`](ranker/) | **bargain-ranker** — a batch job that pulls for-sale listings from RentCast and scores them. The RentCast API key stays in `~/.config/bargain-ranker.env`, never in this repo. It was written against Bargain Finder **1.x** scoring modules; several of those were removed in extension 2.0.1, so the ranker needs a follow-up before it will run against the current `extension/` tree. |

## Live report

**https://mattsears18.github.io/rental-bargain-finder/**

To publish an updated listings CSV (from this clone):

```bash
./report/scripts/publish.sh /path/to/rent-ratio-YYYY-MM-DD.csv
```

That copies the file to `report/data/listings.csv`, re-syncs `report/shared/` from `shared/`, commits, and pushes. The page computes every return in the browser from the CSV, so there is nothing else to regenerate. `node report/scripts/top-irr.mjs 10` prints the top listings by 5-year IRR. GitHub Actions then republishes the Pages site.

## Working copy

The local clone other agents should use is:

**`/workspace/real-estate`**

Push extension follow-ups under `extension/` and updated CSVs via `report/scripts/publish.sh` (or into `report/data/listings.csv`).

## 5-year return model (`shared/`)

One module, `shared/returns.js`, drives both the extension and the report (the report keeps a synced copy in `report/shared/` because Pages deploys only `report/`; `cd extension && npm run sync` refreshes it, `publish.sh` does too, and a unit test fails if they differ).

Buy at list price (or your offer), hold N years (default 5):

- rent grows at rent growth (3%/yr); expenses (tax, insurance, vacancy, management, maintenance and capex) grow 3%/yr;
- principal and interest come from the loan assumptions, with the balance paid down each year;
- value grows at the appreciation rate; at the end, net proceeds = sale price − selling costs (7%) − loan balance;
- outputs: IRR on cash invested (down payment + closing), total profit, equity multiple, average cash-on-cash, and profit split into cash flow, loan paydown, and appreciation.

Three scenarios: conservative (appreciation − 2 points, floor 0%), expected, and optimistic (+ 2 points). The "instant equity" idea (start value = Zestimate when the price is below it) is on by default only in the optimistic scenario; it is a setting in the extension.

### Appreciation data (free, baked into `shared/appreciation.json`; no network at run time)

Rebuilt by `python3 shared/build-appreciation.py` from public sources: Zillow ZHVI by ZIP (5-yr and 10-yr CAGR), Zillow ZHVF by ZIP (1-year forecast), Census population estimates by county (2020–2024), and Census SAIPE median household income by county (2018–2023, built from the ACS).

```
hist     = 0.6·CAGR10 + 0.4·CAGR5                (whichever exists)
tempered = 0.5·hist + 0.5·3.5%                   (pull the 2020–22 spike toward the long run)
nudge    = 0.2·(forecast1yr − tempered)
tilt     = clamp(0.2·(popCAGR − 0.5%) + 0.1·(incomeCAGR − 3%), ±0.3 pts)
expected = clamp(tempered + nudge + tilt, 1%, 7%)
```

An override (global, or per property in the extension) replaces `expected`. Data as of 2026-10-31:

| ZIP | 10-yr | 5-yr | Zillow 1-yr forecast | Conservative | Expected | Optimistic |
| --- | --- | --- | --- | --- | --- | --- |
| 40385 | 5.5% | 3.5% | 2.1% | 2.0% | **4.0%** | 6.0% |
| 40403 | 6.9% | 5.5% | 1.7% | 2.6% | **4.6%** | 6.6% |
| 40461 | 7.5% | 6.7% | 2.0% | 3.0% | **5.0%** | 7.0% |
| 40475 | 5.8% | 4.4% | 1.6% | 2.1% | **4.1%** | 6.1% |
| 40502 | 6.0% | 7.3% | 2.4% | 2.6% | **4.6%** | 6.6% |
| 40503 | 6.3% | 5.6% | 2.3% | 2.4% | **4.4%** | 6.4% |
| 40504 | 7.4% | 7.0% | 2.4% | 2.9% | **4.9%** | 6.9% |
| 40505 | 7.5% | 6.7% | 2.4% | 2.9% | **4.9%** | 6.9% |
| 40507 | 5.1% | 6.9% | 1.8% | 2.2% | **4.2%** | 6.2% |
| 40508 | 7.4% | 7.5% | 2.8% | 3.1% | **5.1%** | 7.1% |
| 40509 | 6.1% | 5.2% | 2.0% | 2.2% | **4.2%** | 6.2% |
| 40510 | 7.7% | 9.0% | 2.2% | 3.2% | **5.2%** | 7.2% |
| 40511 | 7.1% | 5.7% | 2.1% | 2.5% | **4.5%** | 6.5% |
| 40513 | 5.5% | 5.9% | 2.0% | 2.2% | **4.2%** | 6.2% |
| 40514 | 6.5% | 5.9% | 2.1% | 2.4% | **4.4%** | 6.4% |
| 40515 | 6.3% | 5.8% | 2.2% | 2.4% | **4.4%** | 6.4% |
| 40516 | 5.3% | 4.4% | 2.0% | 1.9% | **3.9%** | 5.9% |
| 40517 | 7.2% | 6.5% | 2.3% | 2.7% | **4.7%** | 6.7% |

This is a model built on free public data, not a forecast.
