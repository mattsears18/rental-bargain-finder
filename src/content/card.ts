/**
 * Compact Bargain Finder card injected on Zillow /homedetails/ pages, in a shadow root so
 * Zillow's CSS cannot restyle it. Re-attached when Zillow's SPA wipes the host node.
 */
import { displayBadge, isProvisional, QUICK_TOOLTIP, shortScoreLabel } from "../lib/score-label";
import { ONE_PCT_LABEL, type OnePct } from "../lib/invest";

export type CardHit = {
  badge: string;
  score: number;
  final?: boolean;
  investScore?: number;
  rent?: number;
  ratioPct?: string;
  onePct?: string;
  cashFlow?: number;
  rentSourceLabel?: string;
  expected?: number;
  gap?: number;
  factors?: string[];
};

const HOST_ID = "bargain-finder-card-host";

const CSS = `
:host, * { box-sizing: border-box; }
.card {
  font: 13px/1.35 system-ui, -apple-system, Segoe UI, sans-serif;
  color: #202124;
  background: #fff;
  border: 1px solid #dadce0;
  border-radius: 12px;
  padding: 10px 12px 8px;
  margin: 8px 0 12px;
  box-shadow: 0 1px 2px rgba(0,0,0,.06);
  max-width: 42rem;
}
.card.floating {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 2147483646;
  width: 320px;
  margin: 0;
  box-shadow: 0 8px 24px rgba(0,0,0,.18);
}
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.brand { font-weight: 800; letter-spacing: 0.02em; font-size: 11px; text-transform: uppercase; color: #3c4043; }
.details {
  font: 650 12px/1 system-ui, sans-serif;
  color: #0b6b36;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-decoration: underline;
}
.row { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; margin: 4px 0; }
.pill {
  display: inline-flex; align-items: center; gap: 0.3em;
  padding: 2px 8px; border-radius: 999px; font-weight: 800; border: 1.5px solid #8fbf9e;
  background: #cfead8; color: #143d24;
}
.pill.mid { background: #f6e7c1; border-color: #d2b36a; color: #5c4308; }
.pill.low { background: #f6d4d0; border-color: #d18b84; color: #6b1d16; }
.pill.prov { background: #fff; border: 2px dashed #3c4043; color: #202124; }
.tag { font-size: 10.5px; font-weight: 700; letter-spacing: 0.03em; text-transform: uppercase;
  padding: 1px 6px; border-radius: 999px; border: 1.5px solid #3c4043; }
.tag.pass { background: #cfead8; border-color: #5ea674; color: #143d24; }
.tag.near { background: #f6e7c1; border-color: #d2b36a; color: #5c4308; }
.tag.fail { background: #f6d4d0; border-color: #d18b84; color: #6b1d16; }
.metric { color: #3c4043; }
.metric b { color: #202124; }
.factors { margin: 6px 0 0; padding: 0 0 0 18px; color: #3c4043; }
.factors li { margin: 1px 0; }
.muted { color: #5f6368; font-size: 12px; }
`;

function tone(score?: number) {
  if (score == null) return "";
  if (score >= 70) return "";
  if (score >= 40) return "mid";
  return "low";
}

function money(n?: number) {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function cash(n?: number) {
  if (n == null || !Number.isFinite(n)) return "—";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}$${Math.abs(Math.round(n)).toLocaleString("en-US")}/mo`;
}

function gapPct(gap?: number) {
  if (gap == null || !Number.isFinite(gap)) return "—";
  const pct = `${Math.abs(gap * 100).toFixed(0)}%`;
  if (Math.abs(gap) < 0.005) return "at expected price";
  return gap > 0 ? `${pct} under expected` : `${pct} over expected`;
}

export function isDetailPage(href = location.href): boolean {
  try {
    const u = new URL(href);
    return /(^|\.)zillow\.com$/i.test(u.hostname) && /\/homedetails\//.test(u.pathname);
  } catch {
    return false;
  }
}

/** Where to put the card. Fail quietly (floating) if Zillow's price block isn't on the page. */
export function findCardAnchor(root?: ParentNode): { parent: Element; before: Node | null; floating: boolean } {
  const scope = root ?? (typeof document !== "undefined" ? document : undefined);
  const doc = scope && "ownerDocument" in scope && (scope as Element).ownerDocument ? (scope as Element).ownerDocument! : (scope as Document | undefined);
  const q = (sel: string) => scope?.querySelector?.(sel) ?? null;
  const price = q("[data-testid='price']");
  if (price?.parentElement) return { parent: price.parentElement, before: price.nextSibling, floating: false };
  const chips = q("[data-testid='home-details-chip-container'], [data-testid='fs-chip-container']");
  if (chips?.parentElement) return { parent: chips.parentElement, before: chips.nextSibling, floating: false };
  const beds = q("[data-testid='bed-bath-sqft-facts']");
  if (beds?.parentElement) return { parent: beds.parentElement, before: beds, floating: false };
  const body = doc?.body ?? (typeof document !== "undefined" ? document.body : undefined);
  return { parent: body ?? (scope as Element), before: null, floating: true };
}

function renderInner(hit: CardHit | undefined): string {
  if (!hit || hit.score < 0) {
    return `<div class="muted">Bargain Finder is scoring this listing…</div>`;
  }
  const quick = isProvisional(hit);
  const bargain = quick ? shortScoreLabel(hit.score, false) + " Quick" : displayBadge(hit);
  const one = (hit.onePct === "pass" || hit.onePct === "near" || hit.onePct === "fail" ? hit.onePct : undefined) as OnePct | undefined;
  const factors = (hit.factors ?? []).slice(0, 3);
  return `
    <div class="row">
      <span class="pill ${quick ? "prov" : tone(hit.score)}" title="${quick ? QUICK_TOOLTIP : ""}">${bargain}</span>
      ${hit.investScore != null ? `<span class="metric">Investment <b>${hit.investScore}</b></span>` : `<span class="muted">No rent estimate yet</span>`}
    </div>
    <div class="row">
      ${hit.rent != null ? `<span class="metric">Est. rent <b>${money(hit.rent)}</b>/mo${hit.rentSourceLabel ? ` <span class="muted">(${hit.rentSourceLabel})</span>` : ""}</span>` : ""}
      ${hit.ratioPct ? `<span class="metric">Rent/price <b>${hit.ratioPct}</b></span>` : ""}
      ${one ? `<span class="tag ${one}">${ONE_PCT_LABEL[one]}</span>` : ""}
    </div>
    <div class="row">
      <span class="metric">Est. cash flow <b>${cash(hit.cashFlow)}</b></span>
      <span class="metric">${money(hit.expected)} expected · ${gapPct(hit.gap)}</span>
    </div>
    ${factors.length ? `<ul class="factors">${factors.map((f) => `<li>${f.replace(/</g, "")}</li>`).join("")}</ul>` : ""}
  `;
}

function ensureHost(anchor: { parent: Element; before: Node | null; floating: boolean }): HTMLElement {
  const existing = document.getElementById(HOST_ID) as HTMLElement | null;
  if (existing && anchor.parent.contains(existing) && existing.nextSibling === anchor.before) return existing;
  existing?.remove();
  const host = document.createElement("div");
  host.id = HOST_ID;
  host.setAttribute("data-bargain-finder", "card");
  if (anchor.before && anchor.before.parentNode === anchor.parent) anchor.parent.insertBefore(host, anchor.before);
  else anchor.parent.appendChild(host);
  const shadow = host.attachShadow({ mode: "open" });
  const wrap = document.createElement("div");
  wrap.className = anchor.floating ? "card floating" : "card";
  wrap.innerHTML = `<div class="head"><span class="brand">Bargain Finder</span><button type="button" class="details">Details</button></div><div class="body"></div>`;
  const style = document.createElement("style");
  style.textContent = CSS;
  shadow.append(style, wrap);
  wrap.querySelector(".details")?.addEventListener("click", () => {
    void chrome.runtime.sendMessage({ type: "OPEN_PANEL" }).catch(() => undefined);
  });
  return host;
}

/** Paint or re-attach the card. No-ops (and never throws) off a detail page or if the DOM isn't ready. */
export function paintDetailCard(hit: CardHit | undefined): void {
  try {
    if (!isDetailPage()) {
      document.getElementById(HOST_ID)?.remove();
      return;
    }
    const host = ensureHost(findCardAnchor());
    const body = host.shadowRoot?.querySelector(".body");
    if (body) body.innerHTML = renderInner(hit);
    const wrap = host.shadowRoot?.querySelector(".card");
    if (wrap) wrap.classList.toggle("floating", findCardAnchor().floating && host.parentElement === document.body);
  } catch {
    // fail quietly: never break the Zillow page
  }
}
