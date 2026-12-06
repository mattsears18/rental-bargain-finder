import { getComps } from "../lib/comps";
import { getLandCheck } from "../lib/land";
import { getSlope } from "../lib/land/usgs";
import { cacheClearMisses, cachePruneExpired } from "../lib/cache";
import { scoreListing } from "../lib/score";
import { buildScoreInput } from "../lib/score-input";
import { FINAL_MAX_AGE_MS, canReuse, inputSig, richness, stripGeometry, type FinalRecord } from "../lib/final";
import { mergeInto, sanitize } from "../lib/export";
import { MAX_SAVED, SAVED_KEY, FINALS_KEY, prune, toRecord, upsert, type SavedListing, type SavedMap, type Stage } from "../lib/store";
import type { BargainScore, LandCheck, Listing } from "../lib/types";
import type { PageSnapshot } from "../content/adapter";

export interface Analysis {
  listing: Listing;
  score?: BargainScore;
  scoreError?: string;
  land?: LandCheck;
  landState: "pending" | "running" | "done";
  slopeState?: "pending" | "done";
  landAt?: number;
  /** Inputs (price, status, DOM bucket) the finished score was computed from; see lib/final.ts. */
  sig?: string;
  rich?: 0 | 1;
  compsCount: number;
  compsPrimary?: string;
  updatedAt: number;
}

type ScoreEntry = { badge: string; score: number; /** false while land/slope checks are still running */ final: boolean };
type ScoreMap = Record<string, ScoreEntry>;

const LAND_CONCURRENCY = 2; // each land check already makes ~8 requests, throttled per host
/** Slope is the slowest public lookup: only listings that still have a shot at the top (or the one being viewed) get it. */
const SLOPE_MIN_SCORE = 40;
const MAX_SCORES_IN_MEMORY = 3000;

const analyses = new Map<string, Analysis>();
const scores = new Map<string, ScoreEntry>();
let latest: Analysis | undefined;
let snapshot: PageSnapshot | undefined;
let landQueue: string[] = [];
let slopeQueue: string[] = [];
let workers = 0;
let slopeWorkers = 0;
let landTrouble = 0; // consecutive land checks where several public services failed: back off instead of hammering them
let saved: SavedMap = {};
let finals: Record<string, FinalRecord> = {};

const ready = (async () => {
  try {
    const st = await chrome.storage.local.get(["scores", "snapshot", SAVED_KEY, FINALS_KEY]);
    if (st.scores) for (const [k, v] of Object.entries(st.scores as ScoreMap)) scores.set(k, v);
    if (st[SAVED_KEY] && typeof st[SAVED_KEY] === "object") saved = st[SAVED_KEY] as SavedMap;
    if (st[FINALS_KEY] && typeof st[FINALS_KEY] === "object") finals = st[FINALS_KEY] as Record<string, FinalRecord>;
    void cachePruneExpired();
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
  const input = buildScoreInput(a.listing, a.land, comps);
  if (!input) return { error: "No list price on this page" } as const;
  return scoreListing(input);
}

const compsCache = new Map<string, Awaited<ReturnType<typeof getComps>>>();

async function compsFor(listing: Listing) {
  const hit = compsCache.get(listing.key);
  if (hit) return hit;
  let comps: Awaited<ReturnType<typeof getComps>> = { comps: [], primary: "none" };
  if (listing.lat != null && listing.lon != null) {
    comps = await getComps({ lat: listing.lat, lon: listing.lon, propertyClass: listing.propertyClass });
  }
  compsCache.set(listing.key, comps);
  return comps;
}

/** All checks finished (or failed): the badge is final. Land and slope still running means it is provisional. */
function isDone(a: Analysis): boolean {
  return a.landState === "done" && a.slopeState !== "pending";
}

/** Finished with nothing missing: safe to keep and reuse. A check that failed is retried later instead. */
function isClean(a: Analysis): boolean {
  return isDone(a) && !!a.score && !(a.land?.unavailable?.length);
}

function apply(a: Analysis, scored: ReturnType<typeof scoreNow>) {
  a.score = "error" in scored ? undefined : scored;
  a.scoreError = "error" in scored ? scored.error : undefined;
  a.updatedAt = Date.now();
  commit(a);
}

/** Publish this analysis: the badge, the saved record, and (when finished cleanly) the final score kept for reuse. */
function commit(a: Analysis) {
  const done = isDone(a);
  if (a.score) setScore(a.listing.key, { badge: a.score.badge, score: a.score.score, final: done });
  else if (a.landState === "done" || a.listing.lat == null)
    // Nothing left to wait for: say so instead of leaving "Scoring…" on the card forever.
    setScore(a.listing.key, { badge: "No score · not enough data", score: -1, final: true });
  if (done) {
    a.sig = inputSig(a.listing);
    a.rich = richness(a.listing);
  }
  recordSaved(a, done);
  if (isClean(a)) saveFinal(a);
}

function setScore(key: string, v: ScoreEntry) {
  scores.delete(key); // re-insert so the oldest entries are the ones dropped
  scores.set(key, v);
  if (scores.size > MAX_SCORES_IN_MEMORY) scores.delete(scores.keys().next().value as string);
}

function stageOf(a: Analysis): Stage {
  return a.landState !== "done" ? "quick" : a.slopeState === "pending" ? "land" : "full";
}

/** Every scored listing in Fayette or Madison goes into the saved dataset behind the Top scored view. */
function recordSaved(a: Analysis, final: boolean) {
  if (!a.score) return;
  const rec = toRecord(
    { listing: a.listing, parcelCounty: a.land?.parcel?.county, land: a.land, score: a.score, stage: stageOf(a), final },
    Date.now(),
  );
  if (!rec) return;
  upsert(saved, rec);
  saveSoon();
}

function saveFinal(a: Analysis) {
  if (!a.score) return;
  finals[a.listing.key] = {
    sig: inputSig(a.listing),
    at: a.landAt ?? Date.now(), // age of the land data, so a week-old score is checked again
    rich: richness(a.listing),
    slope: a.land?.slopePct != null,
    score: a.score,
    land: stripGeometry(a.land),
    compsCount: a.compsCount,
    compsPrimary: a.compsPrimary,
  };
  saveSoon();
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
function saveSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    void flushSaved();
  }, 4000);
}

export async function flushSaved() {
  prune(saved, MAX_SAVED);
  for (const k of Object.keys(finals)) if (!saved[k]) delete finals[k];
  try {
    await chrome.storage.local.set({ [SAVED_KEY]: saved, [FINALS_KEY]: finals });
  } catch {
    // quota or storage unavailable: the in-memory copy is still current and the next flush retries
  }
}

function scoresForSnapshot(): ScoreMap {
  const all = Object.fromEntries(scores);
  if (!snapshot?.results.length) return all;
  const out: ScoreMap = {};
  for (const l of snapshot.results) if (all[l.key]) out[l.key] = all[l.key];
  return out;
}

/**
 * Phase 1: comps (bundled Fayette sales) + Zillow's Zestimate. No network. Gives the badge fast.
 * A listing whose finished score is still valid (same price, status and days-on-market bucket, under a week old) keeps it:
 * it is not re-scored just because it came back into view.
 */
async function phase1(listing: Listing): Promise<Analysis> {
  const now = Date.now();
  const prev = analyses.get(listing.key);
  const sig = inputSig(listing);

  if (prev && isDone(prev) && prev.score && prev.sig === sig && richness(listing) <= (prev.rich ?? 0) && now - (prev.landAt ?? now) < FINAL_MAX_AGE_MS) {
    prev.listing = { ...prev.listing, ...listing, description: prev.listing.description ?? listing.description };
    commitSeen(prev);
    return prev;
  }
  const stored = finals[listing.key];
  if (!prev && canReuse(stored, listing, now)) {
    const a: Analysis = {
      listing,
      score: stored.score,
      land: stored.land,
      landState: "done",
      slopeState: "done",
      landAt: stored.at,
      sig: stored.sig,
      rich: stored.rich,
      compsCount: stored.compsCount,
      compsPrimary: stored.compsPrimary,
      updatedAt: now,
    };
    analyses.set(listing.key, a);
    commitSeen(a);
    // Slope is skipped for low scorers; the listing being viewed always gets it.
    if (snapshot?.current?.key === listing.key && !stored.slope && a.land) {
      a.slopeState = "pending";
      slopeQueue.push(listing.key);
    }
    return a;
  }

  const comps = await compsFor(listing);
  const a: Analysis =
    prev ?? { listing, landState: "pending", compsCount: comps.comps.length, compsPrimary: comps.primary, updatedAt: now };
  a.listing = { ...prev?.listing, ...listing };
  a.compsCount = comps.comps.length;
  a.compsPrimary = comps.primary;
  // Land data for a finished listing is older than the cache window: check it again.
  if (prev && isDone(prev) && now - (prev.landAt ?? now) >= FINAL_MAX_AGE_MS) {
    a.landState = "pending";
    a.slopeState = undefined;
  }
  apply(a, scoreNow(a, comps.comps));
  analyses.set(listing.key, a);
  return a;
}

/** Re-announce a kept score (badge + lastSeen) without recomputing it. */
function commitSeen(a: Analysis) {
  if (a.score) setScore(a.listing.key, { badge: a.score.badge, score: a.score.score, final: isDone(a) });
  recordSaved(a, isDone(a));
  if (isClean(a)) saveFinal(a); // re-persist if the stored copy was cleared or lost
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
  const isCurrent = snapshot?.current?.key === key;
  if (isCurrent || (a.score?.score ?? -1) >= SLOPE_MIN_SCORE) slopeQueue.push(key);
  else {
    a.slopeState = "done"; // skipped: a steep lot can only lower a score that is already below the cut-off
    commit(a);
  }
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
      // Several public services failing at once means we are being throttled or they are down: slow down.
      if ((analyses.get(key)?.land?.unavailable?.length ?? 0) >= 3) landTrouble = Math.min(landTrouble + 1, 4);
      else landTrouble = 0;
      if (landTrouble) await new Promise((r) => setTimeout(r, 15_000 * landTrouble));
    }
  } finally {
    workers--;
    if (workers === 0) {
      await broadcast();
      await flushSaved();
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
    await flushSaved();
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
  const payload = { type: "SCORES", scores: scoresForSnapshot() };
  try {
    const tabs = await chrome.tabs.query({ url: ["https://www.zillow.com/*", "https://zillow.com/*"] });
    await Promise.all(
      tabs.map((t) => (t.id != null ? chrome.tabs.sendMessage(t.id, payload).catch(() => undefined) : undefined)),
    );
  } catch {
    // no matching tabs
  }
  await chrome.storage.local.set({
    scores: scoresForSnapshot(),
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
  const ordered = snap.current
    ? [snap.current, ...snap.results.filter((r) => r.key !== snap.current!.key)]
    : [...snap.results];
  const seen = new Set<string>();
  const unique = ordered.filter((l) => (seen.has(l.key) ? false : (seen.add(l.key), true)));

  // A listing that finished with no score (a service was down) gets another go after two minutes; one that scored but had
  // a check fail gets another go after ten.
  for (const l of snap.results) {
    const a = analyses.get(l.key);
    if (!a || !isDone(a) || !a.landAt) continue;
    const age = Date.now() - a.landAt;
    if ((!a.score && age > 120_000) || (a.score && !isClean(a) && age > 600_000)) {
      a.landState = "pending";
      a.slopeState = undefined;
      if (!a.score) scores.delete(l.key);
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
  // After those, best phase-1 score first: with hundreds of listings the likely winners get their land checks first.
  const byScore = (a: string, b: string) => (scores.get(b)?.score ?? -1) - (scores.get(a)?.score ?? -1);
  landQueue = [
    ...pendingKeys.filter((k) => k === snap.current?.key),
    ...pendingKeys.filter((k) => k !== snap.current?.key && !hasBadge(k)),
    ...pendingKeys.filter((k) => k !== snap.current?.key && hasBadge(k)).sort(byScore),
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
        scores: scoresForSnapshot(),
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
  if (msg?.type === "IMPORT_SAVED") {
    void (async () => {
      await ready;
      // The panel has already validated the file; records are re-checked here because this is the only writer.
      const incoming = (Array.isArray(msg.records) ? msg.records : []).map((x: unknown) => sanitize(x)).filter((r: SavedListing | undefined): r is SavedListing => !!r);
      const result = mergeInto(saved, incoming, MAX_SAVED);
      await flushSaved();
      sendResponse({ ok: true, ...result, total: Object.keys(saved).length });
    })();
    return true;
  }
  if (msg?.type === "CLEAR_SAVED") {
    void (async () => {
      saved = {};
      finals = {};
      if (saveTimer) {
        clearTimeout(saveTimer);
        saveTimer = undefined;
      }
      await chrome.storage.local.remove([SAVED_KEY, FINALS_KEY]);
      sendResponse({ ok: true });
    })();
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
