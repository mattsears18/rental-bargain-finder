import { cardElements, ingestSearchResponse, readPage, type PageSnapshot } from "./adapter";

type ScoreMap = Record<string, { badge: string; score: number; final?: boolean }>;

let scores: ScoreMap = {};

function tone(score?: number): string {
  if (score == null) return "wait";
  if (score < 0) return "none";
  if (score >= 70) return "high";
  if (score >= 40) return "mid";
  return "low";
}

function mountPoint(el: Element): { parent: Element; before: Node | null } {
  // Real Zillow cards: put the badge right under the price row inside the card body.
  const wrapper = el.querySelector("[data-c11n-component='PropertyCard.DataWrapper']");
  const firstArea = wrapper?.firstElementChild;
  if (wrapper && firstArea) return { parent: wrapper, before: firstArea.nextSibling };
  const price = el.querySelector("[data-testid='property-card-price'], [data-test='property-card-price'], [data-bf-price]");
  if (price?.parentElement) return { parent: price.parentElement, before: price.nextSibling };
  return { parent: el, before: null };
}

function paint() {
  for (const { key, el } of cardElements()) {
    const hit = scores[key];
    let badge = el.querySelector(":scope .bf-badge") as HTMLElement | null;
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "bf-badge";
      badge.setAttribute("data-bf-badge", "1");
      badge.dataset.bfFor = key;
      const { parent, before } = mountPoint(el);
      parent.insertBefore(badge, before);
    }
    if (hit) {
      if (badge.textContent !== hit.badge) badge.textContent = hit.badge;
      badge.dataset.tone = tone(hit.score);
      badge.dataset.state = hit.score < 0 ? "nodata" : "scored";
      // Provisional until land and slope checks finish: dimmed with a "checking…" tail (see badges.css).
      badge.dataset.final = hit.final === false ? "0" : "1";
      badge.title = hit.final === false ? "Provisional score: flood, soils, parcel and slope checks are still running" : "";
    } else if (!badge.textContent) {
      badge.textContent = "Scoring…";
      badge.dataset.tone = "wait";
      badge.dataset.state = "pending";
    }
  }
}

async function publish(snap: PageSnapshot) {
  try {
    await chrome.runtime.sendMessage({ type: "PAGE_SNAPSHOT", snapshot: snap });
  } catch {
    // Extension reloaded; the next tick retries.
  }
}

let lastSig = "";
let lastPublish = 0;
function tick() {
  const snap = readPage();
  const keys = snap.results.map((r) => r.key).join(",");
  const sig = `${location.href}|${snap.results.length}|${snap.current?.key ?? ""}|${keys.length}`;
  const pending = document.querySelector(".bf-badge[data-state='pending']") != null;
  const now = Date.now();
  // Re-publish when the page changed, or every 15 s while badges are still waiting (the service worker may have restarted).
  if (sig !== lastSig || (pending && now - lastPublish > 15_000)) {
    lastSig = sig;
    lastPublish = now;
    void publish(snap);
  }
  paint();
}

// Search responses the page itself received (copied by hook.ts in the page world): the full set behind a map pan or zoom.
window.addEventListener("message", (ev: MessageEvent) => {
  if (ev.source !== window || ev.origin !== window.location.origin) return;
  const text = (ev.data as Record<string, unknown> | null)?.["bargain-finder:search-response"];
  if (typeof text !== "string") return;
  if (ingestSearchResponse(text) > 0) schedule();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "SCORES" && msg.scores) {
    scores = msg.scores as ScoreMap;
    paint();
  }
});

// Debounced observer: Zillow re-renders cards on scroll, pagination and map pan, and can drop our badge node.
let timer: number | undefined;
function schedule() {
  if (timer != null) return;
  timer = window.setTimeout(() => {
    timer = undefined;
    tick();
  }, 250);
}

chrome.runtime
  .sendMessage({ type: "GET_LATEST" })
  .then((r: { scores?: ScoreMap } | undefined) => {
    if (r?.scores) scores = r.scores;
  })
  .catch(() => undefined)
  .finally(() => tick());
const mo = new MutationObserver(schedule);
mo.observe(document.documentElement, { childList: true, subtree: true });
setInterval(tick, 2000);
