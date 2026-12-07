/**
 * Service worker. Tracks ONE property per Zillow tab: the listing the content script says is open (a /homedetails/ page,
 * or the listing modal over a search). It runs flood / slope / EPA / ACS-rent lookups for that property only, and hands
 * the state to the side panel (storage.session) and to the tab's on-page card (tabs.sendMessage). No queues, no lists.
 */
import { getLandCheck } from "../lib/land";
import { getSlope } from "../lib/land/usgs";
import { censusBlocked, getCensus } from "../lib/land/census";
import { cacheClearMisses, cachePruneExpired } from "../lib/cache";
import { curKey, type PropertyState } from "../lib/property";
import type { Listing } from "../lib/types";

const LAND_TIMEOUT_MS = 25_000;
const MAX_STATES = 50;
const states = new Map<string, PropertyState>();
const tabKey = new Map<number, string>();
const running = new Set<string>();
const pinnedTabs = new Set<number>();
export const scanKey = (tabId: number) => `scan:${tabId}`;

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => (t = setTimeout(() => rej(new Error(`${label} timed out`)), ms)))]);
  } finally {
    if (t) clearTimeout(t);
  }
}

function mergeListing(a: Listing, b: Listing): Listing {
  return { ...a, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v != null && v !== "")), key: a.key } as Listing;
}

function push(key: string) {
  const st = states.get(key);
  if (!st) return;
  st.updatedAt = Date.now();
  for (const [tabId, k] of tabKey) {
    if (k !== key) continue;
    const view = { ...st, pinned: pinnedTabs.has(tabId) };
    void chrome.storage.session.set({ [curKey(tabId)]: view }).catch(() => undefined);
    void chrome.tabs.sendMessage(tabId, { type: "STATE", state: view }).catch(() => undefined);
    void chrome.runtime.sendMessage({ type: "TAB_STATE", tabId, state: view }).catch(() => undefined);
  }
}

/** Flood, EPA and ACS rent first (fast); slope after (slow public DEM services). */
async function run(key: string) {
  if (running.has(key)) return;
  running.add(key);
  try {
    const st = states.get(key);
    if (!st) return;
    const { lat, lon } = st.listing;
    if (lat == null || lon == null) {
      st.land = { errors: [], epaSites: [], unavailable: ["flood zone", "slope", "EPA sites"] };
      st.landState = "done";
      st.slopeState = "done";
      push(key);
      return;
    }
    if (st.landState !== "done") {
      st.landState = "running";
      push(key);
      try {
        st.land = await withTimeout(getLandCheck(lat, lon, { withSlope: false }), LAND_TIMEOUT_MS, "land checks");
      } catch (e) {
        st.land = { errors: [e instanceof Error ? e.message : String(e)], epaSites: [], unavailable: ["flood zone", "EPA sites"] };
      }
      st.landState = "done";
      push(key);
    }
    if (st.slopeState !== "done") {
      const slope = await withTimeout(getSlope(lat, lon), LAND_TIMEOUT_MS, "slope").catch(() => undefined);
      st.slopeState = "done";
      if (st.land) {
        st.land.slopePct = slope?.pct;
        st.land.slopeSource = slope?.source;
        if (!slope) st.land.unavailable = [...(st.land.unavailable ?? []), "slope"];
      }
      push(key);
    }
  } finally {
    running.delete(key);
  }
}

function setCurrent(tabId: number, listing: Listing | null, pinned = false): PropertyState | undefined {
  if (pinned) pinnedTabs.add(tabId);
  else pinnedTabs.delete(tabId);
  if (!listing) {
    tabKey.delete(tabId);
    void chrome.storage.session.remove(curKey(tabId)).catch(() => undefined);
    return undefined;
  }
  const key = listing.key;
  const prev = states.get(key);
  const st: PropertyState = prev
    ? { ...prev, listing: mergeListing(prev.listing, listing) }
    : { listing, landState: "pending", slopeState: "pending", updatedAt: Date.now() };
  // A moved pin means a different place: look it up again.
  if (prev && (prev.listing.lat !== st.listing.lat || prev.listing.lon !== st.listing.lon)) {
    st.landState = "pending";
    st.slopeState = "pending";
    st.land = undefined;
  }
  states.delete(key);
  states.set(key, st);
  while (states.size > MAX_STATES) states.delete(states.keys().next().value as string);
  tabKey.set(tabId, key);
  push(key);
  if (st.landState !== "done" || st.slopeState !== "done") void run(key);
  return { ...st, pinned };
}

// Old versions kept saved listings, queues and a big land cache. This version keeps none of it.
async function dropLegacyData() {
  try {
    const st = chrome.storage.local;
    const all = await st.get(null);
    if (all.legacyDropped2) {
      void cachePruneExpired();
      return;
    }
    const doomed = Object.keys(all).filter((k) => k !== "investSettings");
    if (doomed.length) await st.remove(doomed);
    await st.set({ legacyDropped2: true });
  } catch {
    // storage unavailable
  }
}
void dropLegacyData();

chrome.runtime.onInstalled.addListener(() => void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }));
chrome.runtime.onStartup.addListener(() => void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }));
chrome.tabs.onRemoved.addListener((tabId) => {
  tabKey.delete(tabId);
  pinnedTabs.delete(tabId);
  void chrome.storage.session.remove([curKey(tabId), scanKey(tabId)]).catch(() => undefined);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  if (msg?.type === "CURRENT" && tabId != null) {
    sendResponse({ state: setCurrent(tabId, (msg.listing as Listing | null) ?? null) });
    return true;
  }
  if (msg?.type === "PIN_LISTING" && tabId != null && msg.listing) {
    sendResponse({ state: setCurrent(tabId, msg.listing as Listing, true) });
    return true;
  }
  if (msg?.type === "UNPIN" && typeof msg.tabId === "number") {
    setCurrent(msg.tabId, null);
    void chrome.runtime.sendMessage({ type: "TAB_STATE", tabId: msg.tabId, state: undefined }).catch(() => undefined);
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "SCAN_STATE" && tabId != null) {
    void chrome.storage.session.set({ [scanKey(tabId)]: msg.state }).catch(() => undefined);
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "ACS_RENT" && typeof msg.lat === "number" && typeof msg.lon === "number") {
    void getCensus(msg.lat, msg.lon)
      .then((r) => sendResponse({ acsRent: r?.acsRent, blocked: censusBlocked() }))
      .catch(() => sendResponse({ blocked: censusBlocked() }));
    return true;
  }
  if (msg?.type === "OPEN_PANEL") {
    if (tabId != null) void chrome.sidePanel.open({ tabId }).catch(() => undefined);
    sendResponse({ ok: true });
    return true;
  }
  if (msg?.type === "GET_STATE") {
    void (async () => {
      let id: number | undefined = typeof msg.tabId === "number" ? msg.tabId : sender.tab?.id;
      if (id == null) {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        id = tab?.id;
      }
      if (id == null) {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        id = tab?.id;
      }
      const key = id != null ? tabKey.get(id) : undefined;
      const st = key ? states.get(key) : undefined;
      sendResponse({ tabId: id, state: st && id != null ? { ...st, pinned: pinnedTabs.has(id) } : undefined });
    })();
    return true;
  }
  if (msg?.type === "RETRY_LAND" && typeof msg.tabId === "number") {
    void (async () => {
      await cacheClearMisses();
      const key = tabKey.get(msg.tabId);
      const st = key ? states.get(key) : undefined;
      if (key && st) {
        st.landState = "pending";
        st.slopeState = "pending";
        st.land = undefined;
        push(key);
        void run(key);
      }
      sendResponse({ ok: !!st });
    })();
    return true;
  }
  return false;
});
