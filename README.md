# real-estate

Matt Sears's tools for finding investment property in **Fayette and Madison Counties, Kentucky**.

Personal software. Not a product, and not investment, legal, or appraisal advice.

## Where things live

| Path | What |
| --- | --- |
| [`extension/`](extension/) | **Bargain Finder** (Chrome extension, v2.0.1). Open a Zillow listing to see rent-to-price ratio, the 1% rule tag, estimated rent, cash flow, and flood zone. Install via **Load unpacked** in `chrome://extensions` after building (`cd extension && npm install && npm run build`, then load the `packaged/` folder). See that folder's README. |
| [`report/`](report/) | **Rent-to-price report** — every active for-sale listing in those two counties, sortable by rent-to-price ratio, with filters and source-attributed rent estimates. The CSV, the page, and the scripts that rebuild the data all live here. Hosted on GitHub Pages. |
| [`ranker/`](ranker/) | **bargain-ranker** — a batch job that pulls for-sale listings from RentCast and scores them. The RentCast API key stays in `~/.config/bargain-ranker.env`, never in this repo. It was written against Bargain Finder **1.x** scoring modules; several of those were removed in extension 2.0.1, so the ranker needs a follow-up before it will run against the current `extension/` tree. |

## Live report

**https://mattsears18.github.io/real-estate/**

To publish an updated listings CSV (from this clone):

```bash
./report/scripts/publish.sh /path/to/rent-ratio-YYYY-MM-DD.csv
```

That copies the file to `report/data/listings.csv`, commits, and pushes. GitHub Actions then republishes the Pages site.

## Working copy

The local clone other agents should use is:

**`/workspace/real-estate`**

Push extension 2.0.1 follow-ups under `extension/` and updated CSVs via `report/scripts/publish.sh` (or into `report/data/listings.csv`).
