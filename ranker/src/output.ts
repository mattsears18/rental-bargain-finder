import fs from "node:fs";
import path from "node:path";
import type { RankedRow } from "./rank";

export interface RunSummary {
  generatedAt: string;
  runDate: string;
  runId: string;
  mode: string;
  source: "rentcast" | "fixtures";
  pullComplete: boolean;
  requestsThisRun: number;
  budget?: { used: number; limit: number; cycleStart: string };
  counts: {
    fetched: number;
    duplicatesDropped: number;
    notActive: number;
    noPrice: number;
    noCoordinates: number;
    outsideCounties: number;
    inCounties: number;
    fayette: number;
    madison: number;
    scored: number;
    scoreReused: number;
    unscorable: number;
    newListings: number;
    priceCutsSinceLastRun: number;
    delisted: number;
    ranked: number;
    baselineOnly: number;
  };
  firstRun: boolean;
  notes: string[];
}

export const CSV_COLUMNS: { header: string; get: (r: RankedRow) => string | number | boolean | undefined }[] = [
  { header: "rank", get: (r) => r.rank },
  { header: "score", get: (r) => r.score },
  { header: "confidence", get: (r) => r.confidence },
  { header: "county", get: (r) => r.county },
  { header: "address", get: (r) => r.address },
  { header: "zip", get: (r) => r.zip },
  { header: "price", get: (r) => r.price },
  { header: "expected_price", get: (r) => r.expected },
  { header: "gap_pct", get: (r) => Math.round(r.gapPct * 1000) / 10 },
  { header: "reason", get: (r) => r.reason },
  { header: "link", get: (r) => r.link },
  { header: "new_since_last_run", get: (r) => r.isNew },
  { header: "price_cut_since_last_run", get: (r) => (r.priceCutSinceLastRun ? r.priceCutSinceLastRun.from - r.priceCutSinceLastRun.to : "") },
  { header: "prev_price", get: (r) => r.priceCutSinceLastRun?.from },
  { header: "price_cuts_in_listing", get: (r) => r.priceCutsInListing },
  { header: "original_list", get: (r) => r.originalList },
  { header: "days_on_market", get: (r) => r.daysOnMarket },
  { header: "listed_date", get: (r) => r.listedDate },
  { header: "property_type", get: (r) => r.propertyType },
  { header: "listing_type", get: (r) => r.listingType },
  { header: "beds", get: (r) => r.beds },
  { header: "baths", get: (r) => r.baths },
  { header: "sqft", get: (r) => r.sqft },
  { header: "lot_acres", get: (r) => r.lotAcres },
  { header: "year_built", get: (r) => r.yearBuilt },
  { header: "mls", get: (r) => r.mls },
  { header: "flood_zone", get: (r) => r.floodZone },
  { header: "slope_pct", get: (r) => r.slopePct },
  { header: "septic", get: (r) => r.septic },
  { header: "road_frontage", get: (r) => (r.roadFrontage == null ? "" : r.roadFrontage) },
  { header: "comps_count", get: (r) => r.compsCount },
  { header: "comps_source", get: (r) => r.compsPrimary },
  { header: "baseline_only", get: (r) => r.baselineOnly },
  { header: "score_degraded", get: (r) => r.scoreDegraded },
  { header: "city", get: (r) => r.city },
  { header: "first_seen", get: (r) => r.firstSeen },
  { header: "last_seen", get: (r) => r.lastSeen },
  { header: "rentcast_id", get: (r) => r.rentcastId },
];

export function csvCell(v: string | number | boolean | undefined): string {
  if (v === undefined || v === null) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: RankedRow[]): string {
  const head = CSV_COLUMNS.map((c) => c.header).join(",");
  const body = rows.map((r) => CSV_COLUMNS.map((c) => csvCell(c.get(r))).join(","));
  return [head, ...body].join("\n") + "\n";
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const pct = (n: number) => `${n >= 0 ? "" : "+"}${Math.abs(Math.round(n * 100))}%${n >= 0 ? " below" : " above"}`;

function table(rows: RankedRow[]): string[] {
  const out = [
    "| # | Score | Conf | County | Address | Price | Expected | Gap | Why | Flags | Link |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const r of rows) {
    const flags = [
      r.isNew ? "NEW" : "",
      r.priceCutSinceLastRun ? `CUT ${usd(r.priceCutSinceLastRun.from - r.priceCutSinceLastRun.to)}` : "",
      r.baselineOnly ? "area-baseline" : "",
      r.scoreDegraded ? "partial-data" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const addr = r.address.replace(/\|/g, "/");
    out.push(
      `| ${r.rank} | ${r.score} | ${r.confidence} | ${r.county} | ${addr} | ${usd(r.price)} | ${usd(r.expected)} | ${pct(r.gapPct)} | ${r.reason.replace(/\|/g, "/")} | ${flags} | [open](${r.link}) |`,
    );
  }
  return out;
}

export function summaryMarkdown(rows: RankedRow[], s: RunSummary, topN = 25): string {
  const L: string[] = [];
  L.push(`# Bargain ranking, ${s.runDate}${s.source === "fixtures" ? " (FIXTURE DATA, not live listings)" : ""}`);
  L.push("");
  L.push(
    `Mode **${s.mode}**, ${s.pullComplete ? "complete pull" : "**INCOMPLETE pull**"}; ${s.counts.ranked} active listings ranked ` +
      `(${s.counts.fayette} Fayette, ${s.counts.madison} Madison). ${s.requestsThisRun} RentCast request(s) this run` +
      (s.budget ? `, ${s.budget.used}/${s.budget.limit} used this cycle (since ${s.budget.cycleStart}).` : "."),
  );
  L.push(
    `New since last run: ${s.firstRun ? "n/a (first run, everything is new)" : s.counts.newListings}. ` +
      `Price cuts since last run: ${s.firstRun ? "n/a" : s.counts.priceCutsSinceLastRun}. Delisted: ${s.counts.delisted}.`,
  );
  if (s.counts.baselineOnly)
    L.push(
      `${s.counts.baselineOnly} listings have no comps (Madison has no official sales feed), so their score rests on the tract-level area baseline, with the price gap held to a neutral 35-65 band before seller bonuses. Treat those as leads, not verdicts.`,
    );
  for (const n of s.notes) L.push(`- ${n}`);
  L.push("");
  L.push(`## Top ${Math.min(topN, rows.length)} by score`);
  L.push("");
  L.push(...table(rows.slice(0, topN)));
  const news = rows.filter((r) => r.isNew).slice(0, 10);
  if (news.length) {
    L.push("", "## New listings since last run (best 10)", "", ...table(news));
  }
  const cuts = rows.filter((r) => r.priceCutSinceLastRun).slice(0, 10);
  if (cuts.length) {
    L.push("", "## Price cuts since last run (best 10)", "", ...table(cuts));
  }
  const solid = rows.filter((r) => !r.baselineOnly).slice(0, 10);
  if (solid.length) {
    L.push("", "## Best 10 backed by comps or a Zestimate (not area-baseline only)", "", ...table(solid));
  }
  L.push(
    "",
    "Links are Zillow address lookups: RentCast does not return a listing URL, so the link opens the home on Zillow when Zillow has it. MLS number is in the CSV.",
  );
  return L.join("\n") + "\n";
}

export function writeOutputs(
  outDir: string,
  rows: RankedRow[],
  summary: RunSummary,
  removed: { key: string; address: string; lastPrice: number }[],
): string[] {
  fs.mkdirSync(outDir, { recursive: true });
  const date = summary.runDate;
  const files: string[] = [];
  const write = (name: string, body: string) => {
    const p = path.join(outDir, name);
    fs.writeFileSync(p, body);
    files.push(p);
  };
  const json = JSON.stringify({ summary, listings: rows, removed }, null, 1);
  const csv = toCsv(rows);
  const md = summaryMarkdown(rows, summary);
  write(`ranked-${date}.csv`, csv);
  write(`ranked-${date}.json`, json);
  write(`summary-${date}.md`, md);
  write("latest.csv", csv);
  write("latest.json", json);
  write("latest-summary.md", md);
  return files;
}
