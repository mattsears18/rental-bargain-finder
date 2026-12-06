import { cardElements, ingestSearchResponse, readPage, type PageSnapshot } from "./adapter";
import { displayBadge, isProvisional, QUICK_TOOLTIP } from "../lib/score-label";
import { shouldRepublish } from "../lib/work-queue";
import { paintDetailCard, isDetailPage } from "./card";

type ScoreMap = Record<string, { badge: string; score: number; final?: boolean; investScore?: number; rent?: number; ratioPct?: string; onePct?: string; cashFlow?: number; rentSourceLabel?: string; expected?: number; gap?: number; factors?: string[] }>;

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
      const text = displayBadge(hit);
      if (badge.textContent !== text) badge.textContent = text;
      badge.dataset.tone = isProvisional(hit) ? "wait" : tone(hit.score);
      badge.dataset.state = hit.score < 0 ? "nodata" : "scored";
      // Quick/provisional until land and slope checks finish: hollow "~N Quick" badge (see badges.css).
      badge.dataset.final = isProvisional(hit) ? "0" : "1";
      badge.title = isProvisional(hit) ? QUICK_TOOLTIP : "";
    } else if (!badge.textContent) {
      badge.textContent = "Scoring…";
      badge.dataset.tone = "wait";
      badge.dataset.state = "pending";
    }
  }
  if (isDetailPage()) {
    const current = readPage().current?.key;
    paintDetailCard(current ? scores[current] : undefined);
  } else {
    paintDetailCard(undefined);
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
  const provisional = document.querySelector(".bf-badge[data-final='0']") != null;
  const now = Date.now();
  // Re-publish when the page changed, or every 15 s while any badge is still waiting *or still Quick*.
  // (A quick score sets data-state=scored, so only watching "pending" left the SW asleep and the queue stalled.)
  if (shouldRepublish({ sig, lastSig, pending, provisional, now, lastPublish })) {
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
