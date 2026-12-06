import { getComps } from "../lib/comps";
import { getLandCheck } from "../lib/land";
import { getSlope } from "../lib/land/usgs";
import { cacheClearMisses, cachePruneExpired } from "../lib/cache";
import { scoreListing } from "../lib/score";
import { buildScoreInput } from "../lib/score-input";
import { FINAL_MAX_AGE_MS, canReuse, inputSig, richness, stripGeometry, type FinalRecord } from "../lib/final";
import { mergeInto, sanitize } from "../lib/export";
import { MAX_SAVED, SAVED_KEY, FINALS_KEY, listingFromSaved, prune, toRecord, upsert, type SavedListing, type SavedMap, type Stage } from "../lib/store";
import { planWork, recoverLandState, viewStats } from "../lib/work-queue";
import { normalizeAssumptions, scoreInvest, DEFAULT_ASSUMPTIONS, type InvestAssumptions, type InvestResult } from "../lib/invest";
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
  invest?: InvestResult;
}

type ScoreEntry = { badge: string; score: number; /** false while land/slope checks are still running */ final: boolean; investScore?: number; rent?: number; rentRatio?: number; ratioPct?: string; onePct?: string; cashFlow?: number; rentSourceLabel?: string; expected?: number; gap?: number; factors?: string[]; investReason?: string };
type ScoreMap = Record<string, ScoreEntry>;

const LAND_CONCURRENCY = 2; // each land check already makes ~8 requests, throttled per host
/** Slope is the slowest public lookup: only listings that still have a shot at the top (or the one being viewed) get it. */
const SLOPE_MIN_SCORE = 40;
const MAX_SCORES_IN_MEMORY = 3000;
const WORK_KEY = "work";
const WORK_ALARM = "bf-work";
/** Hung public APIs must not pin a worker forever; a stalled worker is how the rest of the queue stops updating. */
const LAND_TIMEOUT_MS = 25_000;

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
/** Listings we still owe a land/slope check, including ones no longer on the current Zillow page. */
let workListings: Record<string, Listing> = {};
let assumptions: InvestAssumptions = { ...DEFAULT_ASSUMPTIONS };
let snapshotGate: Promise<void> = Promise.resolve();
let resuming = false;

const ready = (async () => {
  try {
    const st = await chrome.storage.local.get(["scores", "snapshot", SAVED_KEY, FINALS_KEY, WORK_KEY, "investSettings"]);
    if (st.scores) for (const [k, v] of Object.entries(st.scores as ScoreMap)) scores.set(k, v);
    if (st[SAVED_KEY] && typeof st[SAVED_KEY] === "object") saved = st[SAVED_KEY] as SavedMap;
    if (st[FINALS_KEY] && typeof st[FINALS_KEY] === "object") finals = st[FINALS_KEY] as Record<string, FinalRecord>;
    const work = st[WORK_KEY] as { landQueue?: string[]; slopeQueue?: string[]; listings?: Record<string, Listing> } | undefined;
    if (work?.listings) workListings = work.listings;
    if (Array.isArray(work?.landQueue)) landQueue = work.landQueue;
    if (Array.isArray(work?.slopeQueue)) slopeQueue = work.slopeQueue;
    if (st.investSettings) assumptions = normalizeAssumptions(st.investSettings);
    void cachePruneExpired();
    if (st.snapshot && !snapshot) snapshot = st.snapshot as PageSnapshot;
  } catch {
    // storage unavailable in tests
  }
  void resumeWork();
})();

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  void resumeWork();
});
try {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === WORK_ALARM) void resumeWork();
  });
} catch {
  // alarms not available in some test environments
}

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


function investFor(a: Analysis): InvestResult | undefined {
  const l = a.listing;
  if (!l.listPrice) return undefined;
  return scoreInvest({
    listPrice: l.listPrice,
    rentZestimate: l.rentZestimate,
    unitRents: l.unitRents,
    units: l.units,
    acsRent: a.land?.acsRent,
    taxAnnual: l.taxAnnual,
    taxAssessedValue: l.taxAssessedValue,
    propertyTaxRate: l.propertyTaxRate,
    assumptions,
  });
}

function factorLines(a: Analysis): string[] {
  const s = a.score;
  if (!s) return [];
  const parts = [...(s.parts.penalties ?? []), ...(s.parts.bonuses ?? [])]
    .filter((p) => p.points)
    .sort((x, y) => Math.abs(y.points) - Math.abs(x.points))
    .slice(0, 3)
    .map((p) => `${p.label} ${p.points > 0 ? "+" : ""}${p.points}`);
  return parts;
}

function scoreEntry(a: Analysis, done: boolean): ScoreEntry {
  const inv = a.invest;
  return {
    badge: a.score!.badge,
    score: a.score!.score,
    final: done,
    investScore: inv?.investScore,
    rent: inv?.rent,
    rentRatio: inv?.ratio,
    ratioPct: inv?.ratioPct,
    onePct: inv?.onePct,
    cashFlow: inv != null ? Math.round(inv.cashFlow) : undefined,
    rentSourceLabel: inv?.rentSourceLabel,
    expected: a.score?.expected,
    gap: a.score?.gap,
    factors: factorLines(a),
    investReason: inv?.reason,
  };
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
  a.invest = investFor(a);
  if (a.score) setScore(a.listing.key, scoreEntry(a, done));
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
    { listing: a.listing, parcelCounty: a.land?.parcel?.county, land: a.land, assumptions, score: a.score, stage: stageOf(a), final },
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
  a.invest = investFor(a);
  if (a.score) setScore(a.listing.key, scoreEntry(a, isDone(a)));
  recordSaved(a, isDone(a));
  if (isClean(a)) saveFinal(a); // re-persist if the stored copy was cleared or lost
}

/** Phase 2: land checks (flood, soils, slope, EPA, parcel, ACS/FHFA, frontage), then re-score. */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, rej) => {
        t = setTimeout(() => rej(new Error(`${label} timed out`)), ms);
      }),
    ]);
  } finally {
    if (t) clearTimeout(t);
  }
}

async function phase2(key: string) {
  const a = analyses.get(key);
  if (!a || a.landState !== "pending") return;
  const { lat, lon } = a.listing;
  if (lat == null || lon == null) {
    // Nothing we can look up: finish as a final score (or no-score) instead of leaving a Quick badge forever.
    a.landState = "done";
    a.slopeState = "done";
    a.landAt = Date.now();
    a.land = { errors: [], epaSites: [], unavailable: ["land checks"] };
    const comps = await compsFor(a.listing);
    apply(a, scoreNow(a, comps.comps));
    return;
  }
  a.landState = "running";
  a.updatedAt = Date.now();
  try {
    a.land = await withTimeout(getLandCheck(lat, lon, { withSlope: false }), LAND_TIMEOUT_MS, "land checks");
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
  const slope = lat != null && lon != null ? await withTimeout(getSlope(lat, lon), LAND_TIMEOUT_MS, "slope").catch(() => undefined) : undefined;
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
    // Slope refines a score but must not wait for the whole land queue: with off-page work in
    // the queue that delay left finished listings on a Quick badge (and blocked the current listing).
    // The current listing goes first; other slopes run even while land checks continue (1 at a time).
    while (slopeQueue.length) {
      const current = snapshot?.current?.key;
      const ix = current ? slopeQueue.indexOf(current) : -1;
      const key = (ix >= 0 ? slopeQueue.splice(ix, 1)[0] : slopeQueue.shift())!;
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
  void persistQueues();
  void syncAlarm();
}

async function persistQueues() {
  const listings: Record<string, Listing> = { ...workListings };
  for (const k of new Set([...landQueue, ...slopeQueue])) {
    const a = analyses.get(k);
    if (a) listings[k] = slimListing(a.listing);
  }
  for (const k of Object.keys(listings)) {
    const a = analyses.get(k);
    if (a && isDone(a)) delete listings[k];
  }
  workListings = listings;
  try {
    await chrome.storage.local.set({ [WORK_KEY]: { landQueue, slopeQueue, listings } });
  } catch {
    // storage unavailable: in-memory queues still run in this SW lifetime
  }
}

async function syncAlarm() {
  const needed = landQueue.length > 0 || slopeQueue.length > 0 || [...analyses.values()].some((a) => !isDone(a));
  try {
    if (needed) await chrome.alarms.create(WORK_ALARM, { delayInMinutes: 0.5 });
    else await chrome.alarms.clear(WORK_ALARM);
  } catch {
    // alarms permission missing in tests
  }
}

function rememberListing(l: Listing) {
  workListings[l.key] = slimListing(l);
}

function rebuildQueues() {
  const page = snapshot ? (snapshot.current ? [snapshot.current, ...snapshot.results] : snapshot.results) : [];
  const plan = planWork({
    page,
    currentKey: snapshot?.current?.key,
    saved: Object.values(saved),
    remembered: Object.values(workListings),
    analysis: (k) => {
      const a = analyses.get(k);
      if (!a) return undefined;
      return { landState: a.landState, slopeState: a.slopeState, score: a.score?.score };
    },
    scoreOf: (k) => scores.get(k)?.score ?? saved[k]?.score,
  });
  // Don't re-queue a key a worker in this SW is already processing.
  const inFlight = new Set([...analyses.entries()].filter(([, a]) => a.landState === "running").map(([k]) => k));
  landQueue = plan.landQueue.filter((k) => !inFlight.has(k));
  slopeQueue = plan.slopeQueue;
  for (const l of plan.listings) rememberListing(l);
}

async function ensureWorkAnalyses() {
  const page = snapshot ? (snapshot.current ? [snapshot.current, ...snapshot.results] : [...snapshot.results]) : [];
  const candidates: Listing[] = [
    ...page,
    ...Object.values(saved).filter((s) => !s.final).map(listingFromSaved),
    ...Object.values(workListings),
  ];
  const seen = new Set<string>();
  for (const l of candidates) {
    if (!l?.key || seen.has(l.key)) continue;
    seen.add(l.key);
    const a = analyses.get(l.key);
    if (a?.landState === "running" && workers > 0) continue;
    if (a && isDone(a)) continue;
    if (a && (a.landState === "pending" || a.slopeState === "pending")) continue;
    if (!a && saved[l.key]?.final) continue;
    await phase1(l);
  }
}

/** Wake or recover: leftover "running" items become pending, off-page provisionals rejoin the queue, pumps start. */
async function resumeWork() {
  await ready;
  if (resuming) return;
  resuming = true;
  try {
    if (workers === 0) {
      for (const a of analyses.values()) {
        if (a.landState === "running") a.landState = recoverLandState(a.landState, 0);
      }
    }
    await ensureWorkAnalyses();
    rebuildQueues();
    startPumps();
    await broadcast();
  } finally {
    resuming = false;
  }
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
  const view = viewStats(all.map((l) => scores.get(l.key) ?? {}));
  return {
    ...view,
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
  // Phase 1 for everything on the page, immediately, then any saved/off-page listing still waiting on a final score.
  for (const l of unique) await phase1(l);
  await ensureWorkAnalyses();
  latest = snap.current ? analyses.get(snap.current.key) : undefined;
  rebuildQueues();
  startPumps();
  await broadcast();
}

/** One snapshot at a time so a late pan cannot clobber a queue mid-rebuild. */
function enqueueSnapshot(snap: PageSnapshot) {
  snapshotGate = snapshotGate.then(() => handleSnapshot(snap)).catch(() => undefined);
  return snapshotGate;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "PAGE_SNAPSHOT" && msg.snapshot) {
    void enqueueSnapshot(msg.snapshot as PageSnapshot);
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
  if (msg?.type === "OPEN_PANEL") {
    const tabId = sender.tab?.id;
    if (tabId != null) {
      void chrome.sidePanel.open({ tabId }).catch(() => undefined);
    }
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "GET_INVEST_SETTINGS") {
    sendResponse({ assumptions });
    return true;
  }
  if (msg?.type === "SET_INVEST_SETTINGS") {
    void (async () => {
      await ready;
      assumptions = normalizeAssumptions(msg.assumptions);
      await chrome.storage.local.set({ investSettings: assumptions });
      // Recompute investment fields for everything we have without redoing land checks.
      for (const a of analyses.values()) {
        a.invest = investFor(a);
        if (a.score) {
          const done = isDone(a);
          setScore(a.listing.key, scoreEntry(a, done));
          recordSaved(a, done);
        }
      }
      await flushSaved();
      await broadcast();
      sendResponse({ ok: true, assumptions });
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
