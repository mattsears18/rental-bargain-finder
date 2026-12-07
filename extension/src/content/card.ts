/**
 * Compact investor card injected on Zillow /homedetails/ pages (and the listing modal), in a shadow root so Zillow's CSS
 * cannot restyle it. Re-attached when Zillow's SPA wipes the host node. Order: rent ratio + 1% tag, est. rent + source,
 * monthly cash flow, other return metrics, the hold-period IRR line, then the FEMA flood zone. No soil, septic or slope data here.
 */
import { ONE_PCT_LABEL } from "../lib/invest";
import { CF_DETAILS_KEY } from "../lib/invest";
import { money, pct1, pctInt, renderCashFlowDetails, signedMoney, type PropertyView } from "../lib/property";

const HOST_ID = "bargain-finder-card-host";

let cfDetailsOpen = false;
let cfDetailsLoaded = false;
function loadCfDetailsState() {
  if (cfDetailsLoaded) return;
  cfDetailsLoaded = true;
  void chrome.storage?.local.get(CF_DETAILS_KEY).then((r) => {
    cfDetailsOpen = r[CF_DETAILS_KEY] === true;
  }).catch(() => undefined);
}
function bindCfDetails(host: HTMLElement) {
  const d = host.shadowRoot?.querySelector("details.cf-details") as HTMLDetailsElement | null;
  if (!d) return;
  d.open = cfDetailsOpen;
  d.addEventListener("toggle", () => {
    cfDetailsOpen = d.open;
    void chrome.storage.local.set({ [CF_DETAILS_KEY]: cfDetailsOpen }).catch(() => undefined);
  });
}


const CSS = `
:host, * { box-sizing: border-box; }
.card {
  font: 13px/1.35 system-ui, -apple-system, Segoe UI, sans-serif;
  color: #202124; background: #fff; border: 1px solid #dadce0; border-radius: 12px;
  padding: 10px 12px 8px; margin: 8px 0 12px; box-shadow: 0 1px 2px rgba(0,0,0,.06); max-width: 42rem;
}
.card.floating { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; width: 320px; margin: 0; box-shadow: 0 8px 24px rgba(0,0,0,.18); }
.head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px; }
.brand { font-weight: 800; letter-spacing: 0.02em; font-size: 11px; text-transform: uppercase; color: #3c4043; }
.details { font: 650 12px/1 system-ui, sans-serif; color: #0b6b36; background: none; border: none; padding: 0; cursor: pointer; text-decoration: underline; }
.hero { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin: 2px 0 2px; }
.ratio { font-size: 30px; font-weight: 850; line-height: 1; letter-spacing: -0.02em; }
.ratio small { font-size: 12px; font-weight: 600; color: #5f6368; letter-spacing: 0; margin-left: 4px; }
.tag { font-size: 11px; font-weight: 800; letter-spacing: 0.03em; text-transform: uppercase; padding: 2px 8px; border-radius: 999px; border: 1.5px solid #3c4043; }
.tag.pass { background: #cfead8; border-color: #5ea674; color: #143d24; }
.tag.near { background: #f6e7c1; border-color: #d2b36a; color: #5c4308; }
.tag.fail { background: #f6d4d0; border-color: #d18b84; color: #6b1d16; }
.grade { margin-left: auto; font-weight: 800; color: #3c4043; font-size: 12px; }
.line { margin: 3px 0; color: #3c4043; }
.line b { color: #202124; }
.cf b.pos { color: #0b6b36; } .cf b.neg { color: #b3261e; }
.cf { font-size: 15px; }
.metrics { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 4px 0; color: #3c4043; }
.metrics b { color: #202124; }
.flood { margin: 5px 0 0; padding-top: 5px; border-top: 1px solid #eceff1; font-weight: 600; }
.flood.ok { color: #3c4043; } .flood.warn { color: #8a5a00; }
.flood.bad { color: #b3261e; font-weight: 800; }
.flood.muted { color: #5f6368; font-weight: 500; }
.muted { color: #5f6368; font-size: 12px; }

.warn-rent { margin: 6px 0 4px; padding: 6px 8px; border-radius: 8px; background: #f6e7c1; color: #5c4308; font-size: 12px; font-weight: 650; }
.hoa { margin: 3px 0; }
.cf-details { margin: 8px 0 4px; border-top: 1px solid #eceff1; padding-top: 4px; }
.cf-details summary { cursor: pointer; font-weight: 700; color: #3c4043; }
.cf-body { margin: 6px 0 0; display: grid; gap: 3px 0; }
.cf-row { display: grid; grid-template-columns: 1fr auto; gap: 0 10px; font-size: 12.5px; }
.cf-row .l { color: #5f6368; }
.cf-row .v { font-variant-numeric: tabular-nums; font-weight: 650; text-align: right; }
.cf-row .s { grid-column: 1 / -1; color: #80868b; font-size: 11px; margin-top: -2px; }
.cf-row.total { font-weight: 800; padding-top: 4px; border-top: 1px solid #eceff1; }
.cf-row.info { margin-top: 2px; }
`;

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

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function renderInner(view: PropertyView | undefined): string {
  if (!view || !view.listing.listPrice) return `<div class="muted">Reading this listing…</div>`;
  const inv = view.invest;
  const flood = `<div class="flood ${view.flood.tone}">Flood: ${esc(view.flood.text)}</div>`;
  const hoaLine =
    view.hoaMonthly > 0
      ? `<div class="line hoa">HOA <b>${money(view.hoaMonthly)}</b>/mo</div>`
      : view.hoaUnknown
        ? `<div class="line hoa muted">HOA unknown</div>`
        : "";
  if (!inv) {
    return `<div class="muted">${view.landPending ? "Looking for a rent estimate…" : "No rent estimate for this listing, so no rent ratio."}</div>${hoaLine}${flood}`;
  }
  const cf = inv.cashFlow;
  const warning = view.rentWarning ? `<div class="warn-rent">${esc(view.rentWarning)}</div>` : "";
  return `
    <div class="hero">
      <span class="ratio">${esc(inv.ratioPct)}<small>rent / price</small></span>
      <span class="tag ${inv.onePct}">${ONE_PCT_LABEL[inv.onePct]}</span>
      <span class="grade" title="Investment grade: rent ratio and cash flow">Grade ${inv.grade}</span>
    </div>
    <div class="line">Est. rent <b>${money(inv.rent)}</b>/mo <span class="muted">· ${esc(inv.rentSourceLabel)}${inv.unitsUsed > 1 ? ` · ${inv.unitsUsed} units` : ""}</span></div>
    ${warning}
    ${hoaLine}
    <div class="line cf">Cash flow <b class="${cf >= 0 ? "pos" : "neg"}">${signedMoney(cf)}</b>/mo</div>
    <div class="metrics">
      <span>Cash-on-cash <b>${pct1(inv.cashOnCash)}</b></span>
      <span>Cap rate <b>${pct1(inv.capRate)}</b></span>
      <span>Max offer for 1% <b>${money(inv.maxOffer1Pct)}</b></span>
    </div>
    ${irrLine(view)}
    ${renderCashFlowDetails(view.cashFlow, cfDetailsOpen)}
    ${flood}`;
}

function irrLine(view: PropertyView): string {
  const r = view.returns;
  if (!r) return "";
  const { conservative, expected, optimistic } = r.scenarios;
  const range = `${pctInt(conservative.irr)}–${pctInt(optimistic.irr)}`;
  return `<div class="line irr">${r.holdYears}-yr IRR <b>${pctInt(expected.irr)}</b> <span class="muted">(${range}) · ${pctInt(r.appreciation.expected)}/yr appreciation</span></div>`;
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
  wrap.innerHTML = `<div class="head"><span class="brand">Bargain Finder · rental numbers</span><button type="button" class="details">Details</button></div><div class="body"></div>`;
  const style = document.createElement("style");
  style.textContent = CSS;
  shadow.append(style, wrap);
  wrap.querySelector(".details")?.addEventListener("click", () => {
    void chrome.runtime.sendMessage({ type: "OPEN_PANEL" }).catch(() => undefined);
  });
  return host;
}

/** Paint or re-attach the card. No-ops (and never throws) off a detail page or if the DOM isn't ready. */
export function paintDetailCard(view: PropertyView | undefined): void {
  try {
    if (!isDetailPage()) {
      document.getElementById(HOST_ID)?.remove();
      return;
    }
    const host = ensureHost(findCardAnchor());
    const body = host.shadowRoot?.querySelector(".body");
    loadCfDetailsState();
    if (body) body.innerHTML = renderInner(view);
    bindCfDetails(host);
    const wrap = host.shadowRoot?.querySelector(".card");
    if (wrap) wrap.classList.toggle("floating", findCardAnchor().floating && host.parentElement === document.body);
  } catch {
    // fail quietly: never break the Zillow page
  }
}
