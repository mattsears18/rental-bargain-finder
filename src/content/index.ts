import { cardElements, readPage, type PageSnapshot } from "./adapter";
import type { BargainScore } from "../lib/types";

function tone(score?: number): string {
  if (score == null) return "wait";
  if (score >= 70) return "high";
  if (score >= 40) return "mid";
  return "low";
}

function paint(scores: Record<string, { badge: string; score: number }>) {
  for (const { key, el } of cardElements()) {
    const hit = scores[key];
    let badge = el.querySelector(".bf-badge") as HTMLElement | null;
    if (!badge) {
      badge = document.createElement("div");
      badge.className = "bf-badge";
      badge.setAttribute("data-bf-badge", "1");
      const anchor =
        el.querySelector("[data-test='property-card-price'], [data-bf-price], .list-card-price") ??
        el;
      anchor.parentElement?.insertBefore(badge, anchor.nextSibling) ?? el.appendChild(badge);
    }
    if (hit) {
      badge.textContent = hit.badge;
      badge.dataset.tone = tone(hit.score);
    } else if (!badge.textContent) {
      badge.textContent = "Scoring…";
      badge.dataset.tone = "wait";
    }
  }
}

async function publish(snap: PageSnapshot) {
  try {
    await chrome.runtime.sendMessage({ type: "PAGE_SNAPSHOT", snapshot: snap });
  } catch {
    // Extension reloaded
  }
}

let lastUrl = "";
function tick() {
  const snap = readPage();
  const sig = `${location.href}|${snap.results.length}|${snap.current?.key ?? ""}`;
  if (sig === lastUrl) return;
  lastUrl = sig;
  void publish(snap);
  // Optimistic placeholder badges
  const placeholders: Record<string, { badge: string; score: number }> = {};
  paint(placeholders);
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "SCORES" && msg.scores) paint(msg.scores);
});

tick();
const mo = new MutationObserver(() => tick());
mo.observe(document.documentElement, { childList: true, subtree: true });
setInterval(tick, 2000);

void chrome.runtime.sendMessage({ type: "CONTENT_READY" });
