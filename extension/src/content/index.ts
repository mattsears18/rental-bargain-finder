import { cardElements, ingestSearchResponse, readPage } from "./adapter";
import { paintDetailCard, isDetailPage } from "./card";
import { ONE_PCT_LABEL, normalizeAssumptions, quickRatio, type InvestAssumptions } from "../lib/invest";
import { analyzeProperty, OVERRIDES_KEY, type PropertyOverrides, type PropertyState } from "../lib/property";
import type { Listing } from "../lib/types";

let assumptions: InvestAssumptions = normalizeAssumptions(undefined);
let state: PropertyState | undefined;
let overrides: Record<string, PropertyOverrides> = {};

/** Rent-ratio pill on a search card, from data already on the page (price + rent Zestimate). No network, no land checks. */
function mountPoint(el: Element): { parent: Element; before: Node | null } {
  const wrapper = el.querySelector("[data-c11n-component='PropertyCard.DataWrapper']");
  const firstArea = wrapper?.firstElementChild;
  if (wrapper && firstArea) return { parent: wrapper, before: firstArea.nextSibling };
  const price = el.querySelector("[data-testid='property-card-price'], [data-test='property-card-price'], [data-bf-price]");
  if (price?.parentElement) return { parent: price.parentElement, before: price.nextSibling };
  return { parent: el, before: null };
}

function paintPills(results: Listing[]) {
  const byKey = new Map(results.map((l) => [l.key, l]));
  for (const { key, el } of cardElements()) {
    const q = quickRatio(byKey.get(key) ?? {});
    let pill = el.querySelector(":scope .bf-pill") as HTMLElement | null;
    if (!q) {
      pill?.remove();
      continue;
    }
    if (!pill) {
      pill = document.createElement("div");
      pill.className = "bf-pill";
      pill.setAttribute("data-bf-pill", "1");
      const { parent, before } = mountPoint(el);
      parent.insertBefore(pill, before);
    }
    const text = q.onePct === "pass" ? `${q.ratioPct} ✓` : q.ratioPct;
    if (pill.textContent !== text) pill.textContent = text;
    pill.dataset.tone = q.onePct;
    pill.dataset.key = key;
    const title = `Rent ≈ $${q.rent.toLocaleString("en-US")}/mo · ${ONE_PCT_LABEL[q.onePct]} (Zillow Rent Zestimate ÷ list price)`;
    if (pill.title !== title) pill.title = title;
  }
}

function paintCard(current: Listing | undefined) {
  if (!isDetailPage() || !current) {
    paintDetailCard(undefined);
    return;
  }
  const s: PropertyState =
    state && state.listing.key === current.key
      ? { ...state, listing: { ...state.listing, ...current } }
      : { listing: current, landState: "pending", slopeState: "pending", updatedAt: 0 };
  paintDetailCard(analyzeProperty(s, assumptions, overrides[current.key]));
}

let lastSig = "";
let lastPublish = 0;
function publish(listing: Listing | null) {
  lastPublish = Date.now();
  chrome.runtime
    .sendMessage({ type: "CURRENT", listing })
    .then((r: { state?: PropertyState } | undefined) => {
      if (r?.state && listing && r.state.listing.key === listing.key) {
        state = r.state;
        schedule();
      }
    })
    .catch(() => undefined); // extension reloaded; the next tick retries
}

function tick() {
  const snap = readPage();
  paintPills(snap.results);
  const detail = isDetailPage();
  const current = detail ? snap.current : undefined;
  const sig = current ? [current.key, current.listPrice, current.rentZestimate, current.lat, current.lon, current.taxAnnual, current.units].join("|") : "";
  const incomplete = !!current && (!state || state.listing.key !== current.key || state.landState !== "done" || state.slopeState !== "done");
  const now = Date.now();
  // Tell the worker when the open property changes, and re-ask every 10 s while its lookups are unfinished (a sleeping
  // worker forgets them).
  if (sig !== lastSig || (incomplete && now - lastPublish > 10_000)) {
    lastSig = sig;
    publish(current ?? null);
  }
  paintCard(current);
}

// Search responses the page itself received (copied by hook.ts in the page world): the data behind a modal or a map pan.
window.addEventListener("message", (ev: MessageEvent) => {
  if (ev.source !== window || ev.origin !== window.location.origin) return;
  const text = (ev.data as Record<string, unknown> | null)?.["bargain-finder:search-response"];
  if (typeof text === "string" && ingestSearchResponse(text) > 0) schedule();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "STATE" && msg.state) {
    state = msg.state as PropertyState;
    schedule();
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.investSettings) {
    assumptions = normalizeAssumptions(changes.investSettings.newValue);
    schedule();
  }
  if (changes[OVERRIDES_KEY]) {
    overrides = (changes[OVERRIDES_KEY].newValue as typeof overrides | undefined) ?? {};
    schedule();
  }
});

// Debounced observer: Zillow re-renders on scroll, navigation and modal open, and can drop our nodes.
let timer: number | undefined;
function schedule() {
  if (timer != null) return;
  timer = window.setTimeout(() => {
    timer = undefined;
    tick();
  }, 250);
}

chrome.storage.local
  .get(["investSettings", OVERRIDES_KEY])
  .then((r) => {
    assumptions = normalizeAssumptions(r.investSettings);
    overrides = (r[OVERRIDES_KEY] as typeof overrides | undefined) ?? {};
  })
  .catch(() => undefined)
  .finally(() => tick());
new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
setInterval(tick, 2000);
