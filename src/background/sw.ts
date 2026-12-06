import { getComps } from "../lib/comps";
import { getLandCheck } from "../lib/land";
import { getSlope } from "../lib/land/usgs";
import { cacheClearMisses } from "../lib/cache";
import { median } from "../lib/geo";
import { scoreListing } from "../lib/score";
import type { BargainScore, LandCheck, Listing } from "../lib/types";
import type { PageSnapshot } from "../content/adapter";
import type { OnPageSold } from "../lib/comps";

export interface Analysis {
  listing: Listing;
  score?: BargainScore;
  scoreError?: string;
  land?: LandCheck;
  landState: "pending" | "running" | "done";
  slopeState?: "pending" | "done";
  landAt?: number;
  compsCount: number;
  compsPrimary?: string;
  updatedAt: number;
}

type ScoreMap = Record<string, { badge: string; score: number }>;

const LAND_CONCURRENCY = 2; // each land check already makes ~8 requests, throttled per host

const analyses = new Map<string, Analysis>();
const scores = new Map<string, { badge: string; score: number }>();
let latest: Analysis | undefined;
let snapshot: PageSnapshot | undefined;
let soldOnPage: OnPageSold[] = [];
let areaMedianDom: number | undefined;
let landQueue: string[] = [];
let slopeQueue: string[] = [];
let workers = 0;
let slopeWorkers = 0;

const ready = (async () => {
  try {
    const st = await chrome.storage.local.get(["scores", "snapshot"]);
    if (st.scores) for (const [k, v] of Object.entries(st.scores as ScoreMap)) scores.set(k, v);
    if (st.snapshot && !snapshot) snapshot = st.snapshot as PageSnapshot;
  } catch {
    // storage unavailable in tests
  }
})();

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

function scoreNow(a: Analysis, comps: Awaited<ReturnType<typeof getComps>>["comps"]) {
  const listing = a.listing;
  const land = a.land;
  if (land?.parcel?.propertyClass && !listing.propertyClass) listing.propertyClass = land.parcel.propertyClass;
  if (land?.parcel?.acres && !listing.lotAcres) listing.lotAcres = land.parcel.acres;
  if (!listing.listPrice) return { error: "No list price on this page" } as const;
  return scoreListing({
    listPrice: listing.listPrice,
    livingAreaSqft: listing.livingAreaSqft,
    lotAcres: listing.lotAcres,
    propertyClass: listing.propertyClass ?? land?.parcel?.propertyClass,
    zestimate: listing.zestimate,
    comps,
    acsMedian: land?.acsMedian,
    fhfaFactor: land?.fhfaFactor,
    flood: land?.flood,
    slopePct: land?.slopePct,
    septic: land?.soil?.septic,
    epaSites: land?.epaSites,
    roadFrontage: land?.roadFrontage,
    daysOnMarket: listing.daysOnMarket,
    areaMedianDom,
    priceCuts: listing.priceCuts,
    originalList: listing.originalList,
    description: listing.description,
  });
}

const compsCache = new Map<string, Awaited<ReturnType<typeof getComps>>>();

async function compsFor(listing: Listing) {
  const hit = compsCache.get(listing.key);
  if (hit) return hit;
  let comps: Awaited<ReturnType<typeof getComps>> = { comps: [], primary: "none" };
  if (listing.lat != null && listing.lon != null) {
    comps = await getComps({ lat: listing.lat, lon: listing.lon, propertyClass: listing.propertyClass, soldOnPage });
  }
  compsCache.set(listing.key, comps);
  return comps;
}

function apply(a: Analysis, scored: ReturnType<typeof scoreNow>) {
  a.score = "error" in scored ? undefined : scored;
  a.scoreError = "error" in scored ? scored.error : undefined;
  a.updatedAt = Date.now();
  if (a.score) scores.set(a.listing.key, { badge: a.score.badge, score: a.score.score });
  else if (a.landState === "done" || a.listing.lat == null)
    // Nothing left to wait for: say so instead of leaving "Scoring…" on the card forever.
    scores.set(a.listing.key, { badge: "No score · not enough data", score: -1 });
}

/** Phase 1: comps (bundled Fayette sales or on-page solds) + Zillow's Zestimate. No network. Gives the badge fast. */
async function phase1(listing: Listing): Promise<Analysis> {
  const prev = analyses.get(listing.key);
  const comps = await compsFor(listing);
  const a: Analysis =
    prev ?? { listing, landState: "pending", compsCount: comps.comps.length, compsPrimary: comps.primary, updatedAt: Date.now() };
  a.listing = { ...prev?.listing, ...listing };
  a.compsCount = comps.comps.length;
  a.compsPrimary = comps.primary;
  apply(a, scoreNow(a, comps.comps));
  analyses.set(listing.key, a);
  return a;
}

/** Phase 2: land checks (flood, soils, slope, EPA, parcel, ACS/FHFA, frontage), then re-score. */
async function phase2(key: string) {
  const a = analyses.get(key);
  if (!a || a.landState !== "pending") return;
  const { lat, lon } = a.listing;
  if (lat == null || lon == null) {
    a.landState = "done";
    return;
  }
  a.landState = "running";
  try {
    a.land = await getLandCheck(lat, lon, { withSlope: false });
  } catch (e) {
    a.land = { errors: [e instanceof Error ? e.message : String(e)], epaSites: [], unavailable: ["land checks"] };
  }
  a.landState = "done";
  a.landAt = Date.now();
  a.slopeState = "pending";
  const comps = await compsFor(a.listing);
  apply(a, scoreNow(a, comps.comps));
  if (latest?.listing.key === key) latest = a;
  slopeQueue.push(key);
}

/** Phase 3: slope from public DEM services (slow, flaky). Never blocks the badge. */
async function phase3(key: string) {
  const a = analyses.get(key);
  if (!a || a.slopeState !== "pending") return;
  const { lat, lon } = a.listing;
  const slope = lat != null && lon != null ? await getSlope(lat, lon).catch(() => undefined) : undefined;
  a.slopeState = "done";
  if (a.land) {
    a.land.slopePct = slope?.pct;
    a.land.slopeSource = slope?.source;
    if (!slope) a.land.unavailable = [...(a.land.unavailable ?? []), "slope"];
  }
  const comps = await compsFor(a.listing);
  apply(a, scoreNow(a, comps.comps));
  if (latest?.listing.key === key) latest = a;
}

async function pump() {
  workers++;
  let done = 0;
  try {
    while (landQueue.length) {
      const key = landQueue.shift()!;
      await phase2(key);
      done++;
      scheduleBroadcast();
    }
  } finally {
    workers--;
    if (workers === 0) {
      await broadcast();
      startPumps();
    }
  }
}

async function slopePump() {
  slopeWorkers++;
  let done = 0;
  try {
    // Wait for the land queue first so slope never delays the badges.
    while (slopeQueue.length) {
      if (landQueue.length || workers > 0) {
        await new Promise((r) => setTimeout(r, 1500));
        continue;
      }
      const key = slopeQueue.shift()!;
      await phase3(key);
      done++;
      scheduleBroadcast();
    }
  } finally {
    slopeWorkers--;
    await broadcast();
  }
}

function startPumps() {
  while (workers < LAND_CONCURRENCY && landQueue.length > workers) void pump();
  if (slopeWorkers === 0 && (slopeQueue.length || landQueue.length)) void slopePump();
}

let bcTimer: ReturnType<typeof setTimeout> | undefined;
/** Badges update as each listing finishes, but at most ~3 broadcasts a second. */
function scheduleBroadcast() {
  if (bcTimer) return;
  bcTimer = setTimeout(() => {
    bcTimer = undefined;
    void broadcast();
  }, 300);
}

async function broadcast() {
  const payload = { type: "SCORES", scores: Object.fromEntries(scores) };
  try {
    const tabs = await chrome.tabs.query({ url: ["https://www.zillow.com/*", "https://zillow.com/*"] });
    await Promise.all(
      tabs.map((t) => (t.id != null ? chrome.tabs.sendMessage(t.id, payload).catch(() => undefined) : undefined)),
    );
  } catch {
    // no matching tabs
  }
  await chrome.storage.local.set({
    scores: Object.fromEntries(scores),
    latest,
    snapshot: snapshot ? { ...snapshot, results: snapshot.results.map(slimListing) } : undefined,
    stats: stats(),
  });
}

function slimListing(l: Listing): Listing {
  const { description: _d, ...rest } = l;
  return rest;
}

function stats() {
  const all = snapshot?.results ?? [];
  return {
    total: all.length,
    scored: all.filter((l) => (scores.get(l.key)?.score ?? -1) >= 0).length,
    landDone: all.filter((l) => analyses.get(l.key)?.landState === "done").length,
    slopeDone: all.filter((l) => {
      const a = analyses.get(l.key);
      return !!a && a.landState === "done" && a.slopeState !== "pending";
    }).length,
    updatedAt: Date.now(),
  };
}

async function handleSnapshot(snap: PageSnapshot) {
  await ready;
  snapshot = snap;
  soldOnPage = snap.sold;
  const doms = snap.results.map((r) => r.daysOnMarket).filter((n): n is number => n != null);
  areaMedianDom = median(doms) ?? areaMedianDom;
  const ordered = snap.current
    ? [snap.current, ...snap.results.filter((r) => r.key !== snap.current!.key)]
    : [...snap.results];
  const seen = new Set<string>();
  const unique = ordered.filter((l) => (seen.has(l.key) ? false : (seen.add(l.key), true)));

  // A listing that finished its land checks with no score (a service was down) gets another go after two minutes.
  for (const l of snap.results) {
    const a = analyses.get(l.key);
    if (a && a.landState === "done" && !a.score && a.landAt && Date.now() - a.landAt > 120_000) {
      a.landState = "pending";
      scores.delete(l.key);
    }
  }
  // Phase 1 for everything on the page, immediately.
  for (const l of unique) await phase1(l);
  latest = snap.current ? analyses.get(snap.current.key) : undefined;
  await broadcast();

  // Phase 2 queue: rebuilt from this page every time, so work left over from a previous search or pan is dropped
  // (it is picked up again if that listing comes back on screen). Listings with no badge yet (no Zestimate and no comps)
  // need the ACS baseline from the land step, so they go first; the current listing is always first.
  const hasBadge = (k: string) => (scores.get(k)?.score ?? -1) >= 0;
  const pendingKeys = unique.map((l) => l.key).filter((k) => analyses.get(k)?.landState === "pending");
  landQueue = [
    ...pendingKeys.filter((k) => k === snap.current?.key),
    ...pendingKeys.filter((k) => k !== snap.current?.key && !hasBadge(k)),
    ...pendingKeys.filter((k) => k !== snap.current?.key && hasBadge(k)),
  ];
  const onPage = new Set(unique.map((l) => l.key));
  slopeQueue = slopeQueue.filter((k) => onPage.has(k));
  startPumps();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "PAGE_SNAPSHOT" && msg.snapshot) {
    void handleSnapshot(msg.snapshot as PageSnapshot).then(() => undefined);
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "GET_LATEST") {
    void ready.then(() => sendResponse({ latest, scores: Object.fromEntries(scores), snapshot }));
    return true;
  }
  if (msg?.type === "GET_RESULTS") {
    void ready.then(() =>
      sendResponse({
        results: snapshot?.results ?? [],
        scores: Object.fromEntries(scores),
        currentKey: snapshot?.current?.key,
        stats: stats(),
        sourceInfo: snapshot?.source,
        url: snapshot?.url,
      }),
    );
    return true;
  }
  if (msg?.type === "GET_DEBUG") {
    sendResponse({
      analyses: [...analyses.values()].map((a) => ({
        key: a.listing.key,
        address: a.listing.address,
        price: a.listing.listPrice,
        score: a.score?.score,
        confidence: a.score?.confidence,
        scoreError: a.scoreError,
        landState: a.landState,
        slopeState: a.slopeState,
        compsCount: a.compsCount,
        unavailable: a.land?.unavailable,
        errors: a.land?.errors,
        acs: a.land?.acsMedian,
        slope: a.land?.slopePct,
        frontage: a.land?.roadFrontage,
      })),
    });
    return true;
  }
  if (msg?.type === "RETRY_LAND" && typeof msg.key === "string") {
    void (async () => {
      await cacheClearMisses();
      const a = analyses.get(msg.key);
      if (a) {
        a.landState = "pending";
        a.slopeState = undefined;
        landQueue = [msg.key, ...landQueue.filter((k) => k !== msg.key)];
        startPumps();
      }
      sendResponse({ ok: !!a });
    })();
    return true;
  }
  return false;
});
