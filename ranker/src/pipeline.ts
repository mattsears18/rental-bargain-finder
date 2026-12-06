import type { Listing } from "@engine/types";
import { classifyCounty, type CountyName } from "./counties";
import { dedupeById, normalizeListing, type Normalized } from "./normalize";
import type { RunSummary } from "./output";
import { rankRows, toRow, type RankedRow } from "./rank";
import { pullAll, type PullMode, type SearchArea, type Transport } from "./rentcast";
import type { RequestBudget } from "./budget";
import { mapPool, scoreOne, type EngineDeps } from "./scorer";
import { emptyState, type RunRecord, type State, type StoredListing } from "./store";

export interface PipelineOptions {
  transport: Transport;
  budget: RequestBudget;
  deps: EngineDeps;
  state: State;
  areas: SearchArea[];
  mode: PullMode;
  newDays?: number;
  pageSize?: number;
  source: "rentcast" | "fixtures";
  now?: Date;
  concurrency?: number;
  /** Listings last seen longer ago than this are left out of the ranking (default 9 days: a weekly full pull plus slack). */
  maxAgeDays?: number;
  onProgress?: (done: number, total: number) => void;
  /** Called after each scored batch so a long first run can persist its progress. */
  checkpoint?: (state: State) => void;
}

export interface PipelineResult {
  state: State;
  rows: RankedRow[];
  summary: RunSummary;
  removed: { key: string; address: string; lastPrice: number }[];
}

const pad = (n: number) => String(n).padStart(2, "0");
export const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const runIdFor = (d: Date) => `${localDate(d)}T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

export async function runPipeline(o: PipelineOptions): Promise<PipelineResult> {
  const now = o.now ?? new Date();
  const runDate = localDate(now);
  const runId = runIdFor(now);
  const state: State = o.state ?? emptyState();
  const hadPriorRun = state.runs.length > 0;
  const notes: string[] = [];

  // 1. Fetch
  const pull = await pullAll(o.areas, o.transport, o.budget, { mode: o.mode, newDays: o.newDays, pageSize: o.pageSize });
  for (const a of pull.areas) {
    notes.push(`${a.area.id} circle: ${a.listings.length} listings${a.totalCount != null ? ` (RentCast total ${a.totalCount})` : ""} in ${a.requests} request(s)`);
    if (a.error) notes.push(`Pull problem (${a.area.id}): ${a.error}`);
  }

  // 2. Dedupe (overlapping circles), normalize, filter to the two counties
  const { unique, duplicates } = dedupeById(pull.listings);
  const counts: RunSummary["counts"] = {
    fetched: pull.listings.length,
    duplicatesDropped: duplicates,
    notActive: 0,
    noPrice: 0,
    noCoordinates: 0,
    outsideCounties: 0,
    inCounties: 0,
    fayette: 0,
    madison: 0,
    scored: 0,
    scoreReused: 0,
    unscorable: 0,
    newListings: 0,
    priceCutsSinceLastRun: 0,
    delisted: 0,
    ranked: 0,
    baselineOnly: 0,
  };
  const candidates: { n: Normalized; county: CountyName }[] = [];
  for (const rc of unique) {
    const norm = normalizeListing(rc, now);
    if (!norm.ok) {
      if (norm.reason === "not-active") counts.notActive++;
      else if (norm.reason === "no-price") counts.noPrice++;
      else if (norm.reason === "no-coordinates") counts.noCoordinates++;
      continue;
    }
    const c = classifyCounty({ latitude: norm.value.latitude, longitude: norm.value.longitude, stateFips: norm.value.stateFips, countyFips: norm.value.countyFips, state: rc.state });
    if (!c.county) {
      counts.outsideCounties++;
      continue;
    }
    candidates.push({ n: norm.value, county: c.county });
  }
  counts.inCounties = candidates.length;
  counts.fayette = candidates.filter((c) => c.county === "fayette").length;
  counts.madison = candidates.filter((c) => c.county === "madison").length;

  // 3. Merge into state (first/last seen, price history). prevPrice is read BEFORE the update.
  const prevPrice = new Map<string, number>();
  const seenKeys = new Set<string>();
  for (const { n, county } of candidates) {
    seenKeys.add(n.key);
    const existing = state.listings[n.key];
    const price = n.listing.listPrice as number;
    if (existing) {
      const last = existing.priceHistory[existing.priceHistory.length - 1];
      if (existing.active && last) prevPrice.set(n.key, last.price);
      if (!last || last.price !== price) existing.priceHistory.push({ date: runDate, price });
      existing.county = county;
      existing.lastSeen = runDate;
      existing.lastSeenRun = runId;
      existing.active = true;
      existing.delistedOn = undefined;
      existing.listing = n.listing;
      existing.meta = n.meta;
    } else {
      state.listings[n.key] = {
        key: n.key,
        county,
        firstSeen: runDate,
        firstSeenRun: runId,
        lastSeen: runDate,
        lastSeenRun: runId,
        active: true,
        priceHistory: [{ date: runDate, price }],
        listing: n.listing,
        meta: n.meta,
      };
    }
  }

  // 4. Delist what a COMPLETE full pull no longer returns. A partial or "new only" pull proves nothing about absence.
  const removed: PipelineResult["removed"] = [];
  if (o.mode === "full" && pull.complete) {
    for (const s of Object.values(state.listings)) {
      if (s.active && !seenKeys.has(s.key)) {
        s.active = false;
        s.delistedOn = runDate;
        counts.delisted++;
        removed.push({ key: s.key, address: s.listing.address ?? "", lastPrice: s.listing.listPrice ?? 0 });
      }
    }
  } else if (o.mode === "full") {
    notes.push("Pull was incomplete, so no listing was marked delisted this run.");
  }

  // 5. Score what this run saw (cached land checks make reruns cheap; unchanged listings are reused outright)
  const toScore = [...seenKeys].map((k) => state.listings[k]);
  let done = 0;
  await mapPool(toScore, o.concurrency ?? 4, async (s: StoredListing) => {
    const out = await scoreOne(s.listing as Listing, s.county, o.deps, s.scored, now);
    if (out.stored) {
      s.scored = out.stored;
      if (out.reused) counts.scoreReused++;
      else counts.scored++;
    } else {
      counts.unscorable++;
      s.scored = undefined;
    }
    done++;
    o.onProgress?.(done, toScore.length);
    if (o.checkpoint && done % 50 === 0) o.checkpoint(state);
  });

  // 6. Rank every active listing seen recently
  const maxAgeMs = (o.maxAgeDays ?? 9) * 864e5;
  const ctx = { runId, hadPriorRun, prevPrice };
  const rows = rankRows(
    Object.values(state.listings)
      .filter((s) => s.active && now.getTime() - Date.parse(`${s.lastSeen}T12:00:00`) <= maxAgeMs + 864e5)
      .map((s) => toRow(s, ctx))
      .filter((r): r is Omit<RankedRow, "rank"> => !!r),
  );
  counts.ranked = rows.length;
  counts.newListings = rows.filter((r) => r.isNew).length;
  counts.priceCutsSinceLastRun = rows.filter((r) => r.priceCutSinceLastRun).length;
  counts.baselineOnly = rows.filter((r) => r.baselineOnly).length;

  const rec: RunRecord = {
    id: runId,
    at: now.toISOString(),
    mode: (o.source === "fixtures" ? `fixtures-${o.mode}` : o.mode) as RunRecord["mode"],
    complete: pull.complete,
    requests: pull.requests,
    listingsSeen: candidates.length,
  };
  state.runs.push(rec);

  const summary: RunSummary = {
    generatedAt: now.toISOString(),
    runDate,
    runId,
    mode: o.mode,
    source: o.source,
    pullComplete: pull.complete,
    requestsThisRun: pull.requests,
    budget: o.source === "rentcast" ? { used: o.budget.used, limit: o.budget.limit, cycleStart: o.budget.cycle } : undefined,
    counts,
    firstRun: !hadPriorRun,
    notes,
  };
  return { state, rows, summary, removed };
}
