#!/usr/bin/env -S npx tsx
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setFayetteBundle } from "@engine/comps/fayette-pva";
import fs from "node:fs";
import { BudgetExceeded, FREE_TIER_MONTHLY, RequestBudget } from "./budget";
import { FixtureTransport } from "./fixture-transport";
import { writeOutputs } from "./output";
import { runPipeline } from "./pipeline";
import { DEFAULT_AREAS, requestsForTotals, RentcastAuthError, RentcastTransport } from "./rentcast";
import { liveDeps, type EngineDeps } from "./scorer";
import { installNodeShims } from "./shim";
import { loadState, saveState } from "./store";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const cmd = ["plan", "budget", "run"].includes(args[0] ?? "") ? args.shift()! : "run";
const flag = (n: string) => args.includes(`--${n}`);
const opt = (n: string): string | undefined => {
  const i = args.indexOf(`--${n}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const fixtures = flag("fixtures");
const mode = (opt("mode") ?? "full") as "full" | "new";
const monthlyLimit = Number(process.env.RENTCAST_MONTHLY_LIMIT ?? FREE_TIER_MONTHLY);
const billingDay = Number(process.env.RENTCAST_BILLING_DAY ?? 1);
const stateDir = path.join(ROOT, "state", fixtures ? "fixtures" : "live");
const outDir = path.join(ROOT, "output", fixtures ? "fixtures" : "");
const budget = new RequestBudget(path.join(ROOT, "state", "rentcast-ledger.json"), monthlyLimit, billingDay);

function help(): void {
  console.log(`bargain-ranker

  npm run run                    full pull (RENTCAST_API_KEY required), score, rank, write output/
  npm run run -- --mode new      cheap delta: only listings first listed in the last 3 days (--new-days N)
  npm run run:fixtures           same pipeline on synthetic fixtures (no key, no RentCast requests)
  npm run plan                   show search circles, request estimate, budget left
  tsx src/cli.ts budget set N    sync the local request ledger to the RentCast dashboard count

Env: RENTCAST_API_KEY, RENTCAST_MONTHLY_LIMIT (default ${FREE_TIER_MONTHLY}), RENTCAST_BILLING_DAY (day of month your plan renews, default 1)
Flags: --mode full|new  --new-days N  --concurrency N  --offline (skip land-check network calls; fixtures only)`);
}

async function main(): Promise<number> {
  if (flag("help")) return help(), 0;

  if (cmd === "budget") {
    if (args[0] === "set" && args[1] != null) budget.setUsed(Number(args[1]));
    console.log(`cycle since ${budget.cycle}: ${budget.used}/${budget.limit} used, ${budget.remaining} left`);
    return 0;
  }

  if (cmd === "plan") {
    console.log("Search circles (one per county; neighbors are filtered out by county polygon):");
    for (const a of DEFAULT_AREAS) console.log(`  ${a.id}: center ${a.latitude},${a.longitude} radius ${a.radius} mi`);
    for (const [label, totals] of [
      ["low  (Fayette 500, Madison 400 listings in circle)", [500, 400]],
      ["mid  (Fayette 1,200, Madison 800)", [1200, 800]],
      ["high (Fayette 2,000, Madison 1,200)", [2000, 1200]],
    ] as const) {
      console.log(`  ${label}: ${requestsForTotals([...totals])} requests per full pull`);
    }
    console.log("  new-listings delta (daysOld=*:3): 2 requests (1 per circle) unless >500 new");
    console.log(`Budget: ${budget.used}/${budget.limit} used this cycle (since ${budget.cycle}), ${budget.remaining} left.`);
    console.log("The first live pull prints the exact X-Total-Count per circle, so the real number is known after request 1.");
    return 0;
  }

  const shimStorage = installNodeShims(path.join(ROOT, "state", "land-cache.json"));
  setFayetteBundle(JSON.parse(fs.readFileSync(path.resolve(ROOT, "../bargain-finder/src/data/fayette-sales.json"), "utf8")));
  const stateFile = path.join(stateDir, "state.json");
  const state = loadState(stateFile);

  let transport;
  let source: "rentcast" | "fixtures";
  if (fixtures) {
    transport = FixtureTransport.fromFile(path.join(ROOT, "fixtures/rentcast-sale-listings.json"), new Date("2026-12-06T12:00:00Z"));
    source = "fixtures";
  } else {
    const key = process.env.RENTCAST_API_KEY;
    if (!key) {
      console.error("RENTCAST_API_KEY is not set. Create a free key at https://app.rentcast.io/app/api, then:\n  export RENTCAST_API_KEY=...   (or use --fixtures to try the pipeline on synthetic data)");
      return 2;
    }
    if (budget.remaining < 2) {
      console.error(`Only ${budget.remaining} RentCast request(s) left this cycle (${budget.used}/${budget.limit}); a pull needs at least 2. Refusing to risk overage fees.`);
      return 3;
    }
    transport = new RentcastTransport({ apiKey: key, budget });
    source = "rentcast";
  }

  let deps: EngineDeps = liveDeps;
  if (flag("offline")) {
    deps = {
      getLandCheck: async () => ({ errors: [], epaSites: [], unavailable: [] }),
      getSlope: async () => undefined,
      getComps: liveDeps.getComps,
    };
  }

  const t0 = Date.now();
  const result = await runPipeline({
    transport,
    budget,
    deps,
    state,
    areas: DEFAULT_AREAS,
    mode,
    newDays: Number(opt("new-days") ?? 3),
    source,
    concurrency: Number(opt("concurrency") ?? 4),
    onProgress: (d, t) => {
      if (d % 25 === 0 || d === t) console.error(`  scored ${d}/${t} (${Math.round((Date.now() - t0) / 1000)}s)`);
    },
    checkpoint: (s) => {
      saveState(stateFile, s);
      shimStorage.flush();
    },
  });
  saveState(stateFile, result.state);
  shimStorage.flush();
  const files = writeOutputs(outDir, result.rows, result.summary, result.removed);

  const c = result.summary.counts;
  console.log(
    `${source} ${mode} pull ${result.summary.pullComplete ? "complete" : "INCOMPLETE"}: fetched ${c.fetched}, ${c.inCounties} in Fayette/Madison (${c.fayette}/${c.madison}), ` +
      `${c.outsideCounties} outside, ${c.scored} scored, ${c.scoreReused} reused, ${c.unscorable} unscorable, ${c.newListings} new, ${c.priceCutsSinceLastRun} cut, ${c.delisted} delisted`,
  );
  if (result.summary.budget) console.log(`RentCast requests this run: ${result.summary.requestsThisRun}; cycle ${result.summary.budget.used}/${result.summary.budget.limit}`);
  for (const f of files.filter((f) => !path.basename(f).startsWith("latest"))) console.log(`wrote ${f}`);
  console.log(`wrote ${path.join(outDir, "latest.csv")} (+ latest.json, latest-summary.md)`);
  for (const r of result.rows.slice(0, 5)) console.log(`  #${r.rank} ${r.score} ${r.address} $${r.price} (expected $${r.expected})`);
  return result.summary.pullComplete ? 0 : 4;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    if (e instanceof RentcastAuthError || e instanceof BudgetExceeded) console.error(e.message);
    else console.error(e);
    process.exit(1);
  },
);
