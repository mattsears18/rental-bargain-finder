/**
 * "Scan all pages" controller (content script). Reads the current search's query state, asks Zillow's own search
 * endpoint for each result page with the user's session (one request at a time, with a gap), scores the listings and
 * publishes progress for the banner and the side panel. Results are cached per search in chrome.storage.local.
 */
import { embeddedSearchState, listingsFromResults } from "./adapter";
import type { InvestAssumptions } from "../lib/invest";
import {
  CACHE_MAX_SEARCHES,
  MAX_ACS_LOOKUPS,
  acsCouldMatch,
  cacheFresh,
  capMessage,
  emptyScan,
  isCapped,
  needsAcs,
  pageBody,
  queryStateFromBody,
  queryStateFromUrl,
  runPages,
  scoreListings,
  searchKey,
  type Cached,
  type Obj,
  type ScanState,
} from "../lib/scan";
import type { Listing } from "../lib/types";

const CACHE_KEY = "scanCache";
let getAssumptions: () => InvestAssumptions = () => ({}) as InvestAssumptions;
let onChange: () => void = () => undefined;
let state: ScanState = emptyScan();
let current: Cached | undefined; // what `state.rows` was scored from
let stopRequested = false;
let running = false;
let requestId = 3;
let captured: Obj | undefined; // the last search the page itself asked Zillow for
let lastSent = 0;
let sendTimer: number | undefined;
let capturedStamp = 0;
let lastSig = "";

export function initScan(deps: { assumptions: () => InvestAssumptions; changed: () => void }) {
  getAssumptions = deps.assumptions;
  onChange = deps.changed;
}

/** A copy of a request body the page itself sent to the search endpoint (see hook.ts). */
export function noteRequest(body: string) {
  const qs = queryStateFromBody(body);
  if (qs) {
    captured = qs;
    capturedStamp += 1;
  }
}

export const scanState = () => state;
export const isScanning = () => running;

/** The search the user is looking at: URL state after a pan/filter change, else what the page last requested, else the first render. */
export function currentQueryState(): { qs?: Obj; hint?: { totalCount?: number; perPage?: number; totalPages?: number } } {
  const fromUrl = queryStateFromUrl(location.href);
  if (fromUrl) return { qs: fromUrl };
  if (captured) return { qs: captured };
  const e = embeddedSearchState();
  const qs = queryStateFromBody({ searchQueryState: e.queryState });
  return { qs, hint: e };
}

function publish(force = false) {
  state.updatedAt = Date.now();
  onChange();
  const send = () => {
    sendTimer = undefined;
    lastSent = Date.now();
    void chrome.runtime.sendMessage({ type: "SCAN_STATE", state }).catch(() => undefined);
  };
  if (force || Date.now() - lastSent > 500) {
    if (sendTimer != null) window.clearTimeout(sendTimer);
    send();
  } else if (sendTimer == null) sendTimer = window.setTimeout(send, 500);
}

function rescore() {
  if (!current) return;
  const a = getAssumptions();
  const { rows, matched, noRent } = scoreListings(current.listings, a, current.acs);
  state = {
    ...state,
    rows,
    matched,
    noRent,
    scanned: current.listings.length,
    totalCount: current.totalCount,
    minRatio: a.minRentRatio,
    capped: isCapped(current) && (current.complete || state.status === "done"),
  };
}

async function loadCache(key: string): Promise<Cached | undefined> {
  try {
    const all = ((await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY] ?? {}) as Record<string, Cached>;
    return all[key];
  } catch {
    return undefined;
  }
}

async function saveCache(key: string, c: Cached) {
  try {
    const all = ((await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY] ?? {}) as Record<string, Cached>;
    all[key] = c;
    const keep = Object.entries(all)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, CACHE_MAX_SEARCHES);
    await chrome.storage.local.set({ [CACHE_KEY]: Object.fromEntries(keep) });
  } catch {
    // quota or unavailable: results are still in memory for this tab
  }
}

/** When the search under the user changes (pan, zoom, filter), show its cached scan if there is one, else go idle. */
let lastSeenKey = "";
export async function syncWithSearch() {
  if (running) return;
  const sig = `${location.href}|${capturedStamp}`;
  if (sig === lastSig) return;
  lastSig = sig;
  const { qs } = currentQueryState();
  const key = qs ? searchKey(qs) : "";
  if (key === lastSeenKey) return;
  lastSeenKey = key;
  const a = getAssumptions();
  const cached = key ? await loadCache(key) : undefined;
  if (cached && cacheFresh(cached)) {
    current = cached;
    state = { ...emptyScan(a.minRentRatio), status: cached.complete ? "done" : "stopped", searchKey: key, fromCache: true, cachedAt: cached.at, page: Math.max(0, cached.nextPage - 1), totalPages: cached.totalPages };
    rescore();
    if (state.capped && cached.totalCount) state.message = capMessage(cached.listings.length, cached.totalCount);
  } else {
    current = undefined;
    state = { ...emptyScan(a.minRentRatio), searchKey: key };
  }
  publish(true);
}

export function rescoreAndPublish() {
  if (!current) return;
  rescore();
  publish();
}

export function stopScan() {
  if (!running) return;
  stopRequested = true;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function estimateRents(key: string, c: Cached): Promise<void> {
  const a = getAssumptions();
  const todo = c.listings.filter((l) => needsAcs(l) && !c.acsDone.includes(l.key) && acsCouldMatch(l, a.minRentRatio)).slice(0, MAX_ACS_LOOKUPS);
  if (!todo.length) return;
  state.status = "estimating";
  let done = 0;
  for (const l of todo) {
    if (stopRequested) break;
    state.message = `Estimating rent from census data for homes without a Zillow rent (${done + 1} of ${todo.length})`;
    publish();
    try {
      const r = (await chrome.runtime.sendMessage({ type: "ACS_RENT", lat: l.lat, lon: l.lon })) as { acsRent?: number; blocked?: boolean } | undefined;
      if (r?.acsRent) c.acs[l.key] = r.acsRent;
      if (r?.blocked) break; // census daily limit: leave the rest unrated
      c.acsDone.push(l.key);
    } catch {
      break;
    }
    done += 1;
    if (done % 10 === 0) {
      rescore();
      publish();
    }
  }
  await saveCache(key, c);
}

export async function startScan(opts: { fresh?: boolean } = {}) {
  if (running) return;
  const { qs, hint } = currentQueryState();
  const a = getAssumptions();
  if (!qs) {
    state = { ...emptyScan(a.minRentRatio), status: "error", message: "Could not read this search. Pan or zoom the map once (or change a filter), then try again." };
    publish(true);
    return;
  }
  const key = searchKey(qs);
  lastSeenKey = key;
  // Flip the results column over immediately (hide pagination, show our list) while the first page is in flight.
  if (state.status !== "running") {
    state = { ...emptyScan(a.minRentRatio), status: "running", searchKey: key, page: 0, totalPages: hint?.totalPages ?? state.totalPages, rows: state.searchKey === key ? state.rows : [] };
    publish(true);
  }
  let prior = await loadCache(key);
  if (!cacheFresh(prior)) prior = undefined;
  if (prior?.complete && !opts.fresh) {
    current = prior;
    state = { ...emptyScan(a.minRentRatio), status: "done", searchKey: key, fromCache: true, cachedAt: prior.at, totalPages: prior.totalPages, page: prior.totalPages };
    rescore();
    if (state.capped && prior.totalCount) state.message = capMessage(prior.listings.length, prior.totalCount);
    publish(true);
    return;
  }
  if (opts.fresh) prior = undefined;
  if (prior && !prior.complete) prior = { ...prior };
  if (!prior && hint?.totalPages) prior = undefined; // hints only size the progress display below
  running = true;
  stopRequested = false;
  current = prior ?? { at: Date.now(), complete: false, nextPage: 1, totalPages: hint?.totalPages ?? 0, totalCount: hint?.totalCount, perPage: hint?.perPage, listings: [], acs: {}, acsDone: [] };
  state = { ...emptyScan(a.minRentRatio), status: "running", searchKey: key, page: Math.max(0, current.nextPage - 1), totalPages: current.totalPages };
  rescore();
  publish(true);
  let pages = 0;
  try {
    const outcome = await runPages(
      {
        fetchPage: async (page) => {
          const res = await fetch("/async-create-search-page-state", {
            method: "PUT",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: pageBody(qs, page, ++requestId),
          });
          return { status: res.status, contentType: res.headers.get("content-type") ?? "", text: await res.text() };
        },
        parse: (results) => listingsFromResults(results) as Listing[],
        sleep,
        rand: Math.random,
        isStopped: () => stopRequested,
        onPage: (c, info) => {
          current = c;
          rescore();
          state.status = "running";
          state.page = info.note ? info.page - 1 : info.page;
          state.totalPages = c.totalPages || state.totalPages;
          state.message = info.note;
          if (++pages % 3 === 0) void saveCache(key, c);
          publish();
        },
      },
      current.nextPage > 1 || current.listings.length ? current : undefined,
    );
    current = outcome.cache;
    if (outcome.status === "done") await estimateRents(key, current);
    current.complete = outcome.status === "done" && !stopRequested;
    await saveCache(key, current);
    state.status = stopRequested ? "stopped" : outcome.status === "done" ? "done" : outcome.status;
    state.message = outcome.message;
    state.page = Math.max(0, current.nextPage - 1);
    state.totalPages = current.totalPages || state.totalPages;
    rescore();
    if (state.status === "done" && state.capped && current.totalCount) state.message = capMessage(current.listings.length, current.totalCount);
    if (state.status === "stopped") state.message = "Stopped. Partial results kept; press Resume to continue.";
  } catch (e) {
    state.status = "error";
    state.message = `${e instanceof Error ? e.message : "Scan failed"}. Partial results kept.`;
  } finally {
    running = false;
    publish(true);
  }
}

/** The full listing behind a result row, for the single-property panel. */
export function listingFor(key: string): Listing | undefined {
  return current?.listings.find((l) => l.key === key);
}
