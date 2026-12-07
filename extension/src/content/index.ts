import { cardElements, cardHideTarget, ingestSearchResponse, readPage } from "./adapter";
import { paintDetailCard, isDetailPage } from "./card";
import { ONE_PCT_LABEL, formatRatio, hideSearchCard, normalizeAssumptions, quickRatio, type InvestAssumptions } from "../lib/invest";
import { analyzeProperty, OVERRIDES_KEY, type PropertyOverrides, type PropertyState } from "../lib/property";
import type { Listing } from "../lib/types";
import { initScan, isScanning, listingFor, noteRequest, rescoreAndPublish, scanState, startScan, stopScan, syncWithSearch } from "./scan";
import { beginMatchView, paintScanResults, showMatchResults, showZillowResults, wantsMatchView } from "./results";

let assumptions: InvestAssumptions = normalizeAssumptions(undefined);
let state: PropertyState | undefined;
let overrides: Record<string, PropertyOverrides> = {};
initScan({ assumptions: () => assumptions, changed: () => schedule() });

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
    const listing = byKey.get(key);
    const hoa = listing?.hoaMonthly && listing.hoaMonthly > 0;
    const label = q.onePct === "pass" ? `${q.ratioPct} ✓` : q.ratioPct;
    const html = hoa ? `${label} <span class="bf-hoa">HOA</span>` : label;
    if (pill.innerHTML !== html) pill.innerHTML = html;
    pill.dataset.tone = q.onePct;
    pill.dataset.key = key;
    if (hoa) pill.dataset.hoa = "1"; else delete pill.dataset.hoa;
    const title = `Rent ≈ $${q.rent.toLocaleString("en-US")}/mo · ${ONE_PCT_LABEL[q.onePct]} (Zillow Rent Zestimate ÷ list price)${hoa ? ` · HOA $${Math.round(listing!.hoaMonthly!).toLocaleString("en-US")}/mo` : ""}`;
    if (pill.title !== title) pill.title = title;
  }
  applySearchFilter(results);
}


/** Hide with an inline !important display so Zillow's later utility styles cannot win over a stylesheet class. */
function ensureHideStyle() {
  if (document.getElementById("bf-hide-style")) return;
  const s = document.createElement("style");
  s.id = "bf-hide-style";
  s.textContent = 'html [data-bf-hide="1"], html [data-bf-hide="1"][style] { display: none !important; }';
  (document.documentElement || document.head || document.body).appendChild(s);
}

function setCardHidden(el: HTMLElement, hide: boolean) {
  if (hide) {
    if (!el.hasAttribute("data-bf-hide")) {
      const prev = el.style.getPropertyValue("display");
      const pri = el.style.getPropertyPriority("display");
      if (prev) {
        el.dataset.bfPrevDisplay = prev;
        el.dataset.bfPrevPriority = pri;
      }
    }
    el.setAttribute("data-bf-hide", "1");
    el.classList.add("bf-hidden");
    el.setAttribute("hidden", "");
    el.style.setProperty("display", "none", "important");
    return;
  }
  if (!el.hasAttribute("data-bf-hide") && !el.classList.contains("bf-hidden")) return;
  el.removeAttribute("data-bf-hide");
  el.classList.remove("bf-hidden");
  el.removeAttribute("hidden");
  if (el.style.getPropertyValue("display") === "none") el.style.removeProperty("display");
  if (el.dataset.bfPrevDisplay) {
    el.style.setProperty("display", el.dataset.bfPrevDisplay, el.dataset.bfPrevPriority || undefined);
    delete el.dataset.bfPrevDisplay;
    delete el.dataset.bfPrevPriority;
  }
}

let showAllOverride = false;

function applySearchFilter(results: Listing[]) {
  ensureHideStyle();
  const byKey = new Map(results.map((l) => [l.key, l]));
  const cards = cardElements();
  // Never hide similar-homes cards on a listing page.
  if (isDetailPage()) {
    for (const { el } of cards) setCardHidden(cardHideTarget(el), false);
    document.getElementById("bf-search-banner")?.remove();
    return;
  }
  const filtering = assumptions.searchFilterOn !== false && !showAllOverride;
  let total = 0;
  let shown = 0;
  for (const { key, el } of cards) {
    const q = quickRatio(byKey.get(key) ?? {});
    const hide = filtering && hideSearchCard(q?.ratio, assumptions);
    setCardHidden(cardHideTarget(el), hide);
    total += 1;
    if (!hide) shown += 1;
  }
  paintBanner(shown, total);
}

function bannerHost(): Element | null {
  const list =
    document.getElementById("search-page-list-container") ??
    document.querySelector("[data-testid='search-page-list-container']") ??
    document.getElementById("grid-search-results");
  if (list) return list;
  return document.querySelector("ul[data-c11n-component='List.Root'], ul.photo-cards")?.parentElement ?? null;
}

function scanBannerHtml(): string {
  const sc = scanState();
  const btn = (act: string, label: string) => `<button type="button" data-bf="${act}">${label}</button>`;
  const of = sc.totalPages ? ` of ${sc.totalPages}` : "";
  if (sc.status === "running" || sc.status === "estimating") {
    const what = sc.status === "estimating" ? "estimating rents" : `scanning page ${Math.max(1, sc.page + 1)}${of}`;
    return `<span class="bf-scan">${what} · ${sc.matched} matched</span> ${btn("stop", "stop")} · ${btn("show-matches", "Show matches")}`;
  }
  if (sc.status === "done" || sc.status === "stopped" || sc.status === "blocked" || sc.status === "error") {
    const head =
      sc.status === "done"
        ? `<span class="bf-scan">${sc.matched} matches across all pages</span>`
        : `<span class="bf-scan">scan ${sc.status === "blocked" ? "paused" : sc.status} at page ${sc.page}${of}: ${sc.matched} matched so far</span>`;
    const again = sc.status === "done" ? btn("rescan", "rescan") : btn("resume", "resume");
    return `${head} ${btn("show-matches", "Show matches")} · ${again}`;
  }
  return btn("scan", "Scan all pages");
}

function paintBanner(shown: number, total: number) {
  const host = bannerHost();
  const wanted = assumptions.searchFilterOn !== false && total > 0 && !isDetailPage() && !wantsMatchView(scanState());
  let bar = document.getElementById("bf-search-banner") as HTMLElement | null;
  if (!wanted || !host) {
    bar?.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "bf-search-banner";
    bar.className = "bf-banner";
    bar.addEventListener("click", (ev) => {
      const btn = (ev.target as HTMLElement | null)?.closest("[data-bf]") as HTMLElement | null;
      if (!btn) return;
      ev.preventDefault();
      ev.stopPropagation();
      const act = btn.dataset.bf;
      if (act === "change") {
        void chrome.runtime.sendMessage({ type: "OPEN_PANEL" }).catch(() => undefined);
        return;
      }
      if (act === "scan" || act === "resume") {
        beginMatchView();
        void startScan();
        return;
      }
      if (act === "rescan") {
        beginMatchView();
        void startScan({ fresh: true });
        return;
      }
      if (act === "stop") {
        stopScan();
        return;
      }
      if (act === "show-zillow") {
        showZillowResults();
        schedule();
        return;
      }
      if (act === "show-matches") {
        showMatchResults();
        schedule();
        return;
      }
      if (act === "show-all") showAllOverride = true;
      if (act === "hide") showAllOverride = false;
      schedule();
    });
  }
  const min = formatRatio(assumptions.minRentRatio);
  const text = showAllOverride
    ? `Bargain Finder: showing all ${total} on this page`
    : `Bargain Finder: showing ${shown} of ${total} on this page (min ${min})`;
  const toggle = showAllOverride
    ? `<button type="button" data-bf="hide">hide below ${min}</button>`
    : `<button type="button" data-bf="show-all">show all</button>`;
  const html = `${text} · <button type="button" data-bf="change">change</button> · ${toggle} · ${scanBannerHtml()}`;
  if (bar.innerHTML !== html) bar.innerHTML = html;
  const header = host.querySelector(".search-page-list-header");
  if (header && header.parentElement === host) {
    if (bar.previousElementSibling !== header) header.after(bar);
  } else if (bar.parentElement !== host || host.firstElementChild !== bar) {
    host.prepend(bar);
  }
}

let landWaitStarted = 0;
let landWaitKey = "";
function paintCard(current: Listing | undefined) {
  if (!isDetailPage() || !current) {
    paintDetailCard(undefined);
    landWaitStarted = 0;
    landWaitKey = "";
    return;
  }
  const s: PropertyState =
    state && state.listing.key === current.key
      ? { ...state, listing: { ...state.listing, ...current } }
      : { listing: current, landState: "pending", slopeState: "pending", updatedAt: 0 };
  if (s.listing.key !== landWaitKey) {
    landWaitKey = s.listing.key;
    landWaitStarted = Date.now();
  }
  if (s.landState === "done") landWaitStarted = landWaitStarted || Date.now();
  const pendingSince = s.landState === "done" ? undefined : landWaitStarted || Date.now();
  paintDetailCard(analyzeProperty(s, assumptions, overrides[current.key], { pendingSince, now: Date.now() }));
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
  if (!isDetailPage() && !isScanning()) void syncWithSearch();
  const snap = readPage();
  paintPills(snap.results);
  applySearchFilter(snap.results);
  paintScanResults(scanState());
  const detail = isDetailPage();
  const current = detail ? snap.current : undefined;
  const sig = current ? [current.key, current.listPrice, current.rentZestimate, current.hoaMonthly, current.lat, current.lon, current.taxAnnual, current.units].join("|") : "";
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
  const req = (ev.data as Record<string, unknown> | null)?.["bargain-finder:search-request"];
  if (typeof req === "string") noteRequest(req);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "STATE" && msg.state) {
    state = msg.state as PropertyState;
    schedule();
  }
  if (msg?.type === "SCAN_CMD") {
    if (isDetailPage()) {
      sendResponse({ ok: false });
      return false;
    }
    const cmd = msg.cmd as string;
    if (cmd === "start" || cmd === "resume") { beginMatchView(); void startScan(); }
    else if (cmd === "rescan") { beginMatchView(); void startScan({ fresh: true }); }
    else if (cmd === "stop") stopScan();
    else if (cmd === "show-zillow") showZillowResults();
    else if (cmd === "show-matches") showMatchResults();
    else if (cmd === "pin") {
      const listing = listingFor(String(msg.key));
      if (listing) void chrome.runtime.sendMessage({ type: "PIN_LISTING", listing }).catch(() => undefined);
    } else if (cmd === "state") void syncWithSearch().then(() => void chrome.runtime.sendMessage({ type: "SCAN_STATE", state: scanState() }).catch(() => undefined));
    sendResponse({ ok: true, state: scanState() });
  }
  return false;
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.investSettings) {
    assumptions = normalizeAssumptions(changes.investSettings.newValue);
    showAllOverride = false;
    rescoreAndPublish();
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
document.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement | null)?.closest("#bf-scan-head [data-bf]") as HTMLElement | null;
  if (!btn) return;
  ev.preventDefault();
  ev.stopPropagation();
  const act = btn.dataset.bf;
  if (act === "scan" || act === "resume") { beginMatchView(); void startScan(); }
  else if (act === "rescan") { beginMatchView(); void startScan({ fresh: true }); }
  else if (act === "stop") stopScan();
  else if (act === "show-zillow") { showZillowResults(); schedule(); }
  else if (act === "show-matches") { showMatchResults(); schedule(); }
}, true);
new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
setInterval(tick, 2000);
