/**
 * On-page match list for "Scan all pages": our own container in Zillow's results column, Zillow's paged cards and
 * pagination hidden while it is showing, restored when the user clicks "Show Zillow results". Re-applied after React
 * re-renders (the content script already observes the document).
 */
import { formatRatio } from "../lib/invest";
import { scanCardInner, scanHasView, scanListTitle, type ScanRow, type ScanState } from "../lib/scan";
import { isDetailPage } from "./card";

const ROOT_ID = "bf-scan-results";
const STYLE_ID = "bf-scan-style";
const HIDE = "data-bf-scan-hide";

let preferZillow = false;

export function showZillowResults() {
  preferZillow = true;
}

export function showMatchResults() {
  preferZillow = false;
}

/** Call when a scan starts so the list replaces Zillow's cards immediately. */
export function beginMatchView() {
  preferZillow = false;
}

export const wantsMatchView = (s: ScanState) => !preferZillow && !isDetailPage() && scanHasView(s);

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const s = document.createElement("style");
  s.id = STYLE_ID;
  s.textContent = `html [${HIDE}="1"], html [${HIDE}="1"][style] { display: none !important; }`;
  (document.documentElement || document.head || document.body).appendChild(s);
}

function setHidden(el: HTMLElement, hide: boolean) {
  if (hide) {
    if (!el.hasAttribute(HIDE)) {
      const prev = el.style.getPropertyValue("display");
      const pri = el.style.getPropertyPriority("display");
      if (prev) {
        el.dataset.bfScanPrevDisplay = prev;
        el.dataset.bfScanPrevPriority = pri;
      }
    }
    el.setAttribute(HIDE, "1");
    el.style.setProperty("display", "none", "important");
    return;
  }
  if (!el.hasAttribute(HIDE)) return;
  el.removeAttribute(HIDE);
  if (el.style.getPropertyValue("display") === "none") el.style.removeProperty("display");
  if (el.dataset.bfScanPrevDisplay) {
    el.style.setProperty("display", el.dataset.bfScanPrevDisplay, el.dataset.bfScanPrevPriority || undefined);
    delete el.dataset.bfScanPrevDisplay;
    delete el.dataset.bfScanPrevPriority;
  }
}

/** Zillow's paged result list (the photo-card <ul>), not our match list. */
export function zillowCardLists(root: ParentNode = document): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("ul.photo-cards, ul[data-c11n-component='List.Root']")].filter(
    (el) => !el.closest(`#${ROOT_ID}`),
  );
}

/**
 * Zillow pagination controls (bottom-of-list page numbers, next/prev). Deliberately skips the sort button, which
 * sometimes has a class like a11y-pagination-focus.
 */
export function paginationElements(root: ParentNode = document): HTMLElement[] {
  const out: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  const add = (el: Element | null | undefined) => {
    const node = el instanceof HTMLElement ? el : null;
    if (!node || seen.has(node) || node.closest(`#${ROOT_ID}, #bf-search-banner`)) return;
    if (node.closest("[data-testid='sort-popover-dropdown-button'], .search-page-list-header")) return;
    seen.add(node);
    out.push(node);
  };
  for (const el of root.querySelectorAll<HTMLElement>(
    '[data-testid*="pagination" i], [data-test*="pagination" i], nav[aria-label*="pagination" i], nav[aria-label*="Page" i], .search-pagination',
  )) {
    add(el);
  }
  for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href*="_p/"]')) {
    if (a.closest(`#${ROOT_ID}, #bf-search-banner, .search-page-list-header`)) continue;
    add(a.closest("nav, menu, [class*='Pagination'], [data-testid*='pagination' i]") ?? a.parentElement ?? a);
  }
  for (const el of root.querySelectorAll<HTMLElement>(
    '[aria-label="Next page"], [aria-label="Previous page"], [aria-label="Next Page"], [aria-label="Previous Page"]',
  )) {
    add(el.closest("nav, menu, [class*='Pagination'], [data-testid*='pagination' i]") ?? el);
  }
  return out;
}

function listHost(): HTMLElement | null {
  const list = zillowCardLists()[0];
  if (list?.parentElement) return list.parentElement;
  return (
    (document.getElementById("grid-search-results") as HTMLElement | null) ??
    (document.querySelector("[data-testid='search-page-list-container'], #search-page-list-container") as HTMLElement | null)
  );
}

function headerHtml(s: ScanState): string {
  const btn = (act: string, label: string) => `<button type="button" data-bf="${act}">${label}</button>`;
  const bits = [scanListTitle(s)];
  const busy = s.status === "running" || s.status === "estimating";
  if (busy) bits.push(btn("stop", "Stop"));
  else if (s.status === "done") bits.push(btn("rescan", "Rescan"));
  else if (s.status === "stopped" || s.status === "blocked" || (s.status === "error" && s.scanned > 0)) bits.push(btn("resume", "Resume"));
  bits.push(btn("show-zillow", "Show Zillow results"));
  return bits.join(" · ");
}

function placeRoot(root: HTMLElement) {
  const host = listHost();
  if (!host) return;
  const list = zillowCardLists()[0];
  const header = host.querySelector(".search-page-list-header");
  const banner = document.getElementById("bf-search-banner");
  if (list && list.parentElement === host) {
    if (root.nextElementSibling !== list) host.insertBefore(root, list);
  } else if (banner && banner.parentElement === host) {
    if (banner.nextElementSibling !== root) banner.after(root);
  } else if (header && header.parentElement === host) {
    if (header.nextElementSibling !== root) header.after(root);
  } else if (root.parentElement !== host) {
    host.prepend(root);
  }
}

function syncCards(grid: HTMLElement, rows: ScanRow[]) {
  const existing = new Map([...grid.querySelectorAll<HTMLAnchorElement>(":scope > a.bf-scan-card")].map((el) => [el.dataset.key ?? "", el]));
  let node: Element | null = grid.firstElementChild;
  for (const row of rows) {
    let el = existing.get(row.key);
    if (!el) {
      el = document.createElement("a");
      el.className = "bf-scan-card";
      el.dataset.key = row.key;
    }
    const href = row.url ?? "#";
    if (el.getAttribute("href") !== href) el.setAttribute("href", href);
    const sig = `${row.ratioPct}|${row.cashFlow}|${row.photoUrl}|${row.price}|${row.rent}`;
    if (el.dataset.sig !== sig) {
      el.dataset.sig = sig;
      el.innerHTML = scanCardInner(row);
    }
    if (el !== node) grid.insertBefore(el, node);
    node = el.nextElementSibling;
    existing.delete(row.key);
  }
  for (const el of existing.values()) el.remove();
  while (node) {
    const next = node.nextElementSibling;
    node.remove();
    node = next;
  }
}

/** Paint or hide the match list and (un)hide Zillow's cards + pagination to match the current view. */
export function paintScanResults(state: ScanState) {
  if (typeof document === "undefined") return;
  ensureStyle();
  const wanted = wantsMatchView(state);
  const lists = zillowCardLists();
  const pages = paginationElements();
  for (const el of lists) setHidden(el, wanted);
  for (const el of pages) setHidden(el, wanted);

  let root = document.getElementById(ROOT_ID) as HTMLElement | null;
  if (!wanted) {
    if (root) root.hidden = true;
    return;
  }
  if (!root) {
    root = document.createElement("div");
    root.id = ROOT_ID;
    root.innerHTML = `<div class="bf-scan-head" id="bf-scan-head"></div><div class="bf-scan-grid" id="bf-scan-grid"></div>`;
  }
  root.hidden = false;
  placeRoot(root);
  const head = root.querySelector("#bf-scan-head") as HTMLElement | null;
  if (head) {
    const html = headerHtml(state);
    if (head.innerHTML !== html) head.innerHTML = html;
  }
  const grid = root.querySelector("#bf-scan-grid") as HTMLElement | null;
  if (grid) syncCards(grid, state.rows);
}

export const scanResultsRootId = ROOT_ID;
