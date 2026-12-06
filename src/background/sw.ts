import { getComps } from "../lib/comps";
import { getLandCheck } from "../lib/land";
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
  compsCount: number;
  compsPrimary?: string;
  updatedAt: number;
}

const scores = new Map<string, { badge: string; score: number }>();
let latest: Analysis | undefined;
let snapshot: PageSnapshot | undefined;
const inflight = new Map<string, Promise<Analysis>>();

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

async function analyze(listing: Listing, sold: OnPageSold[], areaMedianDom?: number): Promise<Analysis> {
  const existing = inflight.get(listing.key);
  if (existing) return existing;
  const work = (async () => {
    const lat = listing.lat;
    const lon = listing.lon;
    let comps: Awaited<ReturnType<typeof getComps>> = { comps: [], primary: "none" };
    if (lat != null && lon != null) {
      comps = await getComps({ lat, lon, propertyClass: listing.propertyClass, soldOnPage: sold });
    }
    const scoreNow = (land?: LandCheck) => {
      if (land?.parcel?.propertyClass && !listing.propertyClass)
        listing.propertyClass = land.parcel.propertyClass;
      if (land?.parcel?.acres && !listing.lotAcres) listing.lotAcres = land.parcel.acres;
      if (!listing.listPrice) return { error: "No list price" as const };
      return scoreListing({
        listPrice: listing.listPrice,
        livingAreaSqft: listing.livingAreaSqft,
        lotAcres: listing.lotAcres,
        propertyClass: listing.propertyClass ?? land?.parcel?.propertyClass,
        zestimate: listing.zestimate,
        comps: comps.comps,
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
    };
    // Score from comps and the page first so badges appear before land APIs finish.
    let scored = scoreNow();
    const analysis: Analysis = {
      listing,
      score: "error" in scored ? undefined : scored,
      scoreError: "error" in scored ? scored.error : undefined,
      compsCount: comps.comps.length,
      compsPrimary: comps.primary,
      updatedAt: Date.now(),
    };
    if (analysis.score) scores.set(listing.key, { badge: analysis.score.badge, score: analysis.score.score });
    void broadcastScores();

    if (lat != null && lon != null) {
      try {
        analysis.land = await getLandCheck(lat, lon);
        scored = scoreNow(analysis.land);
        analysis.score = "error" in scored ? undefined : scored;
        analysis.scoreError = "error" in scored ? scored.error : undefined;
        analysis.updatedAt = Date.now();
        if (analysis.score) scores.set(listing.key, { badge: analysis.score.badge, score: analysis.score.score });
      } catch (e) {
        analysis.land = { errors: [e instanceof Error ? e.message : String(e)], epaSites: [] };
      }
    }
    return analysis;
  })();
  inflight.set(listing.key, work);
  try {
    return await work;
  } finally {
    inflight.delete(listing.key);
  }
}

async function broadcastScores(tabId?: number) {
  const payload = { type: "SCORES", scores: Object.fromEntries(scores) };
  const ids = new Set<number>();
  if (tabId != null) ids.add(tabId);
  try {
    const tabs = await chrome.tabs.query({ url: ["https://www.zillow.com/*", "https://zillow.com/*"] });
    for (const tab of tabs) if (tab.id != null) ids.add(tab.id);
  } catch {
    // no tabs permission is required for tabs we created, but query may fail
  }
  for (const id of ids) {
    try {
      await chrome.tabs.sendMessage(id, payload);
    } catch {
      // tab has no content script
    }
  }
  await chrome.storage.local.set({
    scores: Object.fromEntries(scores),
    latest,
    snapshotMeta: snapshot
      ? { url: snapshot.url, count: snapshot.results.length, updatedAt: Date.now() }
      : undefined,
  });
}

async function handleSnapshot(snap: PageSnapshot, tabId?: number) {
  snapshot = snap;
  const doms = snap.results.map((r) => r.daysOnMarket).filter((n): n is number => n != null);
  const areaMedianDom = median(doms);
  // Score the focused listing first, then the rest of the search results.
  const queue = snap.current
    ? [snap.current, ...snap.results.filter((r) => r.key !== snap.current!.key)]
    : [...snap.results];
  // Unique by key
  const seen = new Set<string>();
  const unique = queue.filter((l) => (seen.has(l.key) ? false : (seen.add(l.key), true)));
  if (unique[0]) {
    latest = await analyze(unique[0], snap.sold, areaMedianDom);
    await chrome.storage.local.set({ latest });
    await broadcastScores(tabId);
  }
  // Remaining listings, a few at a time so we don't stampede public APIs.
  const rest = unique.slice(1);
  const concurrency = 3;
  let i = 0;
  async function worker() {
    while (i < rest.length) {
      const item = rest[i++];
      await analyze(item, snap.sold, areaMedianDom);
      if (i % 3 === 0) await broadcastScores(tabId);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, rest.length) }, () => worker()));
  await broadcastScores(tabId);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (msg?.type === "PAGE_SNAPSHOT" && msg.snapshot) {
    void handleSnapshot(msg.snapshot as PageSnapshot, tabId);
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "GET_LATEST") {
    sendResponse({ latest, scores: Object.fromEntries(scores), snapshot });
    return true;
  }
  if (msg?.type === "GET_RESULTS") {
    sendResponse({
      results: snapshot?.results ?? [],
      scores: Object.fromEntries(scores),
      currentKey: snapshot?.current?.key,
    });
    return true;
  }
  return false;
});
