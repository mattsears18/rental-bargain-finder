/**
 * "Scan all pages": pure logic for paging through one Zillow search with the page's own search endpoint, scoring each
 * listing for rent ratio and keeping the ones at or above the minimum. No chrome APIs here, so it is unit-testable; the
 * content script (content/scan.ts) supplies fetch, storage and messaging.
 */
import { formatRatio, normalizeAssumptions, scoreInvest, type InvestAssumptions, type OnePct, type RentSource } from "./invest";
import type { Listing } from "./types";

export type Obj = Record<string, unknown>;

/** Zillow serves at most this many result pages for one search (about 41 listings each, so ~820 in total). */
export const ZILLOW_MAX_PAGES = 20;
export const PAGE_GAP_MS = [1400, 2600] as const;
export const RETRY_WAITS_MS = [4000, 9000, 20000] as const;
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
export const CACHE_MAX_SEARCHES = 6;
export const MAX_ACS_LOOKUPS = 150;

// ---------- the search ----------

const stable = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(stable)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.entries(v as Obj)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, x]) => [k, stable(x)]),
        )
      : typeof v === "number"
        ? Math.round(v * 1e4) / 1e4
        : v;

/** The search query state without paging, as Zillow builds it. Anything that is not an object yields undefined. */
export function cleanQueryState(qs: unknown): Obj | undefined {
  if (!qs || typeof qs !== "object" || Array.isArray(qs)) return undefined;
  const { pagination: _p, ...rest } = qs as Obj;
  void _p;
  return Object.keys(rest).length ? rest : undefined;
}

/** `searchQueryState` from a Zillow search URL (the SPA puts it there after a pan, zoom or filter change). */
export function queryStateFromUrl(href: string): Obj | undefined {
  try {
    const raw = new URL(href, "https://www.zillow.com").searchParams.get("searchQueryState");
    return raw ? cleanQueryState(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

/** `searchQueryState` from a request body the page itself sent to the search endpoint. */
export function queryStateFromBody(body: unknown): Obj | undefined {
  try {
    const o = typeof body === "string" ? (JSON.parse(body) as Obj) : (body as Obj);
    return cleanQueryState(o?.searchQueryState);
  } catch {
    return undefined;
  }
}

/** Stable id for "the same search": region, map bounds, filters and sort. Page number is not part of it. */
export function searchKey(qs: Obj): string {
  const s = JSON.stringify(stable({ ...qs, pagination: undefined, isMapVisible: undefined, mapZoom: undefined }));
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `scan:${h.toString(36)}`;
}

/** The body Zillow's own page sends to ask for one page of list results. */
export function pageBody(qs: Obj, page: number, requestId: number): string {
  return JSON.stringify({
    searchQueryState: { ...qs, pagination: page > 1 ? { currentPage: page } : {} },
    wants: { cat1: ["listResults"], cat2: ["total"] },
    requestId,
    isDebugRequest: false,
  });
}

// ---------- reading a response ----------

export type PageResult =
  | { kind: "ok"; results: Obj[]; totalCount?: number; totalPages?: number; perPage?: number }
  | { kind: "blocked"; reason: string }
  | { kind: "retry"; reason: string }
  | { kind: "error"; reason: string };

const dig = (o: unknown, path: string[]): unknown => path.reduce<unknown>((a, k) => (a && typeof a === "object" ? (a as Obj)[k] : undefined), o);
const posInt = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined);
const CAPTCHA_RE = /captcha|px-captcha|press\s*(?:&|and)\s*hold|are you a (?:human|robot)|unusual activity|access denied|verify you are/i;

/** Interprets one HTTP response from the search endpoint. Never throws. */
export function interpretPage(status: number, contentType: string, text: string): PageResult {
  if (status === 403 || status === 401) return { kind: "blocked", reason: `Zillow answered ${status} (blocked or signed out)` };
  if (status === 429) return { kind: "retry", reason: "Zillow asked us to slow down (429)" };
  if (status >= 500) return { kind: "retry", reason: `Zillow server error ${status}` };
  const body = typeof text === "string" ? text : "";
  const looksJson = body.trimStart().startsWith("{");
  if (!looksJson) {
    if (CAPTCHA_RE.test(body) || /text\/html/i.test(contentType)) return { kind: "blocked", reason: "Zillow showed a human-check (captcha) instead of results" };
    return { kind: "error", reason: `Unexpected response (HTTP ${status})` };
  }
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return { kind: "error", reason: "Zillow response was not valid JSON" };
  }
  if (status < 200 || status >= 300) return { kind: "error", reason: `HTTP ${status}` };
  if (dig(data, ["captchaUrl"]) || dig(data, ["captcha"]) || (dig(data, ["cat1"]) == null && CAPTCHA_RE.test(body.slice(0, 2000)))) {
    return { kind: "blocked", reason: "Zillow showed a human-check (captcha) instead of results" };
  }
  const sr = (dig(data, ["cat1", "searchResults"]) ?? dig(data, ["searchResults"])) as Obj | undefined;
  const list = sr?.listResults;
  if (!Array.isArray(list)) return { kind: "error", reason: "Zillow response had no list results" };
  const sl = (dig(data, ["cat1", "searchList"]) ?? dig(data, ["searchList"])) as Obj | undefined;
  return {
    kind: "ok",
    results: list.filter((r): r is Obj => !!r && typeof r === "object"),
    totalCount: posInt(sl?.totalResultCount) ?? posInt(dig(data, ["categoryTotals", "cat1", "totalResultCount"])) ?? posInt(dig(data, ["totalResultCount"])),
    totalPages: posInt(sl?.totalPages),
    perPage: posInt(sl?.resultsPerPage),
  };
}

// ---------- scoring ----------

export interface ScanRow {
  key: string;
  url?: string;
  address: string;
  price?: number;
  rent?: number;
  ratio?: number;
  ratioPct?: string;
  cashFlow?: number;
  hoa?: number;
  rentSource?: RentSource;
  beds?: number;
  baths?: number;
  sqft?: number;
  homeType?: string;
  photoUrl?: string;
  statusText?: string;
  onePct?: OnePct;
}

export function zillowUrl(l: Listing): string | undefined {
  if (!l.url) return l.zpid ? `https://www.zillow.com/homedetails/${l.zpid}_zpid/` : undefined;
  return l.url.startsWith("http") ? l.url : `https://www.zillow.com${l.url}`;
}

/** Highest rent ratio first; listings with no ratio sink to the bottom. Always returns a new array. */
export function sortScanRows(rows: ScanRow[]): ScanRow[] {
  return [...rows].sort((x, y) => (y.ratio ?? -1) - (x.ratio ?? -1) || (y.cashFlow ?? 0) - (x.cashFlow ?? 0) || x.key.localeCompare(y.key));
}

/** Score every listing and keep those at or above the minimum ratio, best ratio first. Pure. */
export function scoreListings(
  listings: Listing[],
  assumptions: Partial<InvestAssumptions> | undefined,
  acs: Record<string, number> = {},
): { rows: ScanRow[]; matched: number; noRent: number } {
  const a = normalizeAssumptions(assumptions);
  const rows: ScanRow[] = [];
  const unrated: ScanRow[] = [];
  let matched = 0;
  for (const l of listings) {
    const base = {
      key: l.key,
      url: zillowUrl(l),
      address: [l.address, l.address && l.city ? l.city : undefined].filter(Boolean).join(", ") || l.address || l.key,
      price: l.listPrice,
      hoa: l.hoaMonthly && l.hoaMonthly > 0 ? l.hoaMonthly : undefined,
      beds: l.beds,
      baths: l.baths,
      sqft: l.livingAreaSqft,
      homeType: l.homeType,
      photoUrl: l.photoUrl,
      statusText: l.statusText,
    };
    const inv = l.listPrice
      ? scoreInvest({
          listPrice: l.listPrice,
          rentZestimate: l.rentZestimate,
          unitRents: l.unitRents,
          units: l.units,
          acsRent: acs[l.key],
          livingAreaSqft: l.livingAreaSqft,
          taxAnnual: l.taxAnnual,
          taxAssessedValue: l.taxAssessedValue,
          propertyTaxRate: l.propertyTaxRate,
          hoaMonthly: l.hoaMonthly,
          assumptions: a,
        })
      : undefined;
    if (!inv) {
      if (a.showNoRent) unrated.push(base);
      continue;
    }
    if (a.searchFilterOn !== false && inv.ratio < a.minRentRatio) continue;
    matched += 1;
    rows.push({ ...base, rent: Math.round(inv.rent), ratio: inv.ratio, ratioPct: inv.ratioPct, cashFlow: Math.round(inv.cashFlow), rentSource: inv.rentSource, onePct: inv.onePct });
  }
  return { rows: [...sortScanRows(rows), ...unrated], matched, noRent: unrated.length };
}

/** Listings that need the census fallback: no Zillow rent figure at all. */
export function needsAcs(l: Listing): boolean {
  return !!l.listPrice && !(l.rentZestimate && l.rentZestimate > 0) && !(l.unitRents ?? []).some((n) => n > 0) && l.lat != null && l.lon != null;
}

/** Drop bulky fields before caching a listing. */
export function trimListing(l: Listing): Listing {
  const { description: _d, priceCuts: _p, ...rest } = l;
  void _d;
  void _p;
  return rest as Listing;
}

// ---------- state shown in the panel and banner ----------

export type ScanStatus = "idle" | "running" | "estimating" | "done" | "stopped" | "blocked" | "error";

export interface ScanState {
  status: ScanStatus;
  searchKey?: string;
  page: number;
  totalPages: number;
  totalCount?: number;
  scanned: number;
  matched: number;
  noRent: number;
  /** Zillow showed fewer results than the search actually has (it only serves ~20 pages). */
  capped: boolean;
  message?: string;
  cachedAt?: number;
  fromCache?: boolean;
  minRatio: number;
  rows: ScanRow[];
  updatedAt: number;
}

export const emptyScan = (minRatio = 0.009): ScanState => ({
  status: "idle",
  page: 0,
  totalPages: 0,
  scanned: 0,
  matched: 0,
  noRent: 0,
  capped: false,
  minRatio,
  rows: [],
  updatedAt: 0,
});

export function capMessage(shown: number, total: number): string {
  return `Zillow only serves ${shown.toLocaleString("en-US")} of this search's ${total.toLocaleString("en-US")} results. Zoom the map in or narrow the filters (price, beds, area) and scan again to see the rest.`;
}

export interface Cached {
  at: number;
  complete: boolean;
  /** Next page to fetch when a scan was stopped or blocked part-way. */
  nextPage: number;
  totalCount?: number;
  totalPages: number;
  perPage?: number;
  listings: Listing[];
  acs: Record<string, number>;
  acsDone: string[];
}

export const cacheFresh = (c: Cached | undefined, now = Date.now()): c is Cached => !!c && now - c.at < CACHE_TTL_MS;

// ---------- the paging loop ----------

export interface ScanDeps {
  /** One HTTP exchange with the search endpoint for a page number. */
  fetchPage(page: number): Promise<{ status: number; contentType: string; text: string }>;
  parse(results: Obj[]): Listing[];
  sleep(ms: number): Promise<void>;
  rand(): number;
  isStopped(): boolean;
  /** Called after every page with the cache entry so far. */
  onPage(c: Cached, info: { page: number; note?: string }): void;
}

export type ScanOutcome = { status: "done" | "stopped" | "blocked" | "error"; message?: string; cache: Cached };

/**
 * Pages 1..N sequentially (starting from `from`, merging into `prior`) with a gentle gap, retry with backoff on 429 and
 * 5xx, and a hard pause on 403 or a captcha (partial results are kept in the returned cache entry).
 */
export async function runPages(deps: ScanDeps, prior?: Cached, now: () => number = Date.now): Promise<ScanOutcome> {
  const cache: Cached = prior
    ? { ...prior, listings: [...prior.listings], complete: false }
    : { at: now(), complete: false, nextPage: 1, totalPages: 0, listings: [], acs: {}, acsDone: [] };
  const seen = new Set(cache.listings.map((l) => l.key));
  let page = Math.max(1, cache.nextPage);
  let first = true;
  while (page <= (cache.totalPages || ZILLOW_MAX_PAGES)) {
    if (deps.isStopped()) return { status: "stopped", cache };
    if (!first) await deps.sleep(PAGE_GAP_MS[0] + deps.rand() * (PAGE_GAP_MS[1] - PAGE_GAP_MS[0]));
    first = false;
    if (deps.isStopped()) return { status: "stopped", cache };
    let result: PageResult | undefined;
    for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt++) {
      try {
        const res = await deps.fetchPage(page);
        result = interpretPage(res.status, res.contentType, res.text);
      } catch (e) {
        result = { kind: "retry", reason: e instanceof Error ? e.message : "network error" };
      }
      if (result.kind !== "retry" || attempt === RETRY_WAITS_MS.length) break;
      deps.onPage(cache, { page, note: `${result.reason}; waiting to retry` });
      await deps.sleep(RETRY_WAITS_MS[attempt] + deps.rand() * 1000);
      if (deps.isStopped()) return { status: "stopped", cache };
    }
    if (!result || result.kind === "retry") return { status: "error", message: `${result?.reason ?? "Request failed"}. Partial results kept.`, cache };
    if (result.kind === "blocked") return { status: "blocked", message: `${result.reason}. Partial results kept; open Zillow, clear any check, then resume.`, cache };
    if (result.kind === "error") return { status: "error", message: `${result.reason}. Partial results kept.`, cache };
    if (result.totalCount != null) cache.totalCount = result.totalCount;
    if (result.perPage) cache.perPage = result.perPage;
    if (!cache.perPage && result.results.length) cache.perPage = result.results.length;
    const pages = result.totalPages ?? (cache.totalCount && cache.perPage ? Math.ceil(cache.totalCount / cache.perPage) : undefined);
    if (pages) cache.totalPages = Math.min(ZILLOW_MAX_PAGES, pages);
    else if (!cache.totalPages) cache.totalPages = page; // single page of results
    let fresh = 0;
    for (const l of deps.parse(result.results)) {
      if (seen.has(l.key)) continue;
      seen.add(l.key);
      cache.listings.push(trimListing(l));
      fresh += 1;
    }
    cache.nextPage = page + 1;
    cache.at = now();
    deps.onPage(cache, { page });
    if (!result.results.length || (fresh === 0 && page > 1)) break;
    page += 1;
  }
  cache.complete = true;
  cache.nextPage = cache.totalPages + 1;
  return { status: "done", cache };
}

/** True when the search has more results than Zillow will serve (it stops after ZILLOW_MAX_PAGES pages). */
export function isCapped(c: Pick<Cached, "totalCount" | "perPage">): boolean {
  return !!c.totalCount && !!c.perPage && Math.ceil(c.totalCount / c.perPage) > ZILLOW_MAX_PAGES;
}

/**
 * Whether the census median rent could possibly lift this listing to the minimum ratio. Skips pointless lookups (an
 * $900k listing needs a ~$8k rent at 0.9%), which also protects the census API's daily limit.
 */
export function acsCouldMatch(l: Pick<Listing, "listPrice" | "units">, minRatio: number): boolean {
  if (!l.listPrice) return false;
  const units = l.units && l.units >= 2 ? Math.round(l.units) : 1;
  return l.listPrice * minRatio <= 4000 * units;
}


/** The heading shown above the on-page match list (and a short summary in the panel). */
export function scanListTitle(s: Pick<ScanState, "status" | "matched" | "totalPages" | "page" | "minRatio">): string {
  const min = formatRatio(s.minRatio);
  const n = s.matched;
  const noun = n === 1 ? "match" : "matches";
  if (s.status === "running" || s.status === "estimating") {
    const pages = s.totalPages ? `${Math.max(1, s.page || 1)} of ${s.totalPages} pages` : "the pages scanned so far";
    return `Bargain Finder: ${n} ${noun} across ${pages} so far (min ${min})`;
  }
  if (s.status === "done") {
    const pages = s.totalPages ? `all ${s.totalPages} pages` : "all pages";
    return `Bargain Finder: ${n} ${noun} across ${pages} (min ${min})`;
  }
  const pages = s.totalPages && s.page ? `page ${s.page} of ${s.totalPages}` : "the pages scanned so far";
  return `Bargain Finder: ${n} ${noun} so far (${pages}, min ${min})`;
}

const matchNoun = (n: number) => (n === 1 ? "match" : "matches");

/** Page currently being fetched (the next one after those already scored). */
export function scanPageInFlight(s: Pick<ScanState, "status" | "page" | "totalPages">): number {
  const done = Math.max(0, s.page || 0);
  if (s.status === "done") return s.totalPages || done;
  if (s.totalPages) return Math.min(s.totalPages, Math.max(1, done + (s.status === "running" ? 1 : 0)) || 1);
  return Math.max(1, done + (s.status === "running" ? 1 : 0));
}

/** Progress bar value/max, filling by pages completed. */
export function scanProgress(s: Pick<ScanState, "status" | "page" | "totalPages">): { value: number; max: number } {
  const max = Math.max(1, s.totalPages || 20);
  if (s.status === "done" || s.status === "estimating") return { value: max, max };
  return { value: Math.min(max, Math.max(0, s.page || 0)), max };
}

/** Short title for the on-page results header (loading, done, paused, error). */
export function scanHeadTitle(s: Pick<ScanState, "status" | "matched" | "totalPages" | "page">): string {
  const n = s.matched;
  const noun = matchNoun(n);
  if (s.status === "running") {
    const of = s.totalPages ? ` of ${s.totalPages}` : "";
    return `Scanning page ${scanPageInFlight(s)}${of}`;
  }
  if (s.status === "estimating") return "Estimating rents for homes without a Zillow rent";
  if (s.status === "done") {
    const pages = s.totalPages ? `all ${s.totalPages} pages` : "all pages";
    return `Done: ${n} ${noun} across ${pages}`;
  }
  if (s.status === "blocked") return "Paused — Zillow asked for a human check";
  if (s.status === "stopped") {
    const of = s.totalPages ? ` of ${s.totalPages}` : "";
    return `Stopped at page ${Math.max(0, s.page)}${of}`;
  }
  if (s.status === "error") return "Scan ran into a problem";
  return scanListTitle({ ...s, minRatio: 0 });
}

export function scanHeadCounts(s: Pick<ScanState, "scanned" | "matched" | "minRatio">): string {
  return `${s.scanned.toLocaleString("en-US")} scanned · ${s.matched.toLocaleString("en-US")} ${matchNoun(s.matched)} (min ${formatRatio(s.minRatio)})`;
}

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** Inner HTML of one on-page match card (the wrapper is an <a href>). Pure, for tests. */
export function scanCardInner(r: ScanRow): string {
  const facts = [
    r.beds != null ? `<b>${r.beds}</b> bds` : "",
    r.baths != null ? `<b>${r.baths}</b> ba` : "",
    r.sqft ? `<b>${r.sqft.toLocaleString("en-US")}</b> sqft` : "",
  ].filter(Boolean).join(" <span class=\"bf-dot\">·</span> ");
  const photo = r.photoUrl
    ? `<img class="bf-scan-photo" src="${esc(r.photoUrl)}" alt="" loading="lazy" />`
    : `<div class="bf-scan-photo bf-scan-photo-empty" aria-hidden="true"></div>`;
  const cf = r.cashFlow;
  const cfHtml = cf == null ? "" : `<span class="bf-scan-cf${cf < 0 ? " neg" : ""}">${cf < 0 ? "−" : "+"}$${Math.abs(cf).toLocaleString("en-US")}/mo cash flow</span>`;
  const hoa = r.hoa ? `<span class="bf-scan-hoa">HOA ${money(r.hoa)}</span>` : "";
  const pill = r.ratioPct
    ? `<span class="bf-pill" data-tone="${r.onePct ?? ""}">${esc(r.ratioPct)}${r.onePct === "pass" ? " ✓" : ""}</span>`
    : `<span class="bf-pill">no rent est.</span>`;
  const status = r.statusText ? `<span class="bf-scan-status">${esc(r.statusText)}</span>` : "";
  const rent = r.rent != null ? `<span class="bf-scan-rent">Rent ${money(r.rent)}${r.rentSource?.startsWith("acs") ? " (census)" : ""}</span>` : "";
  return `${photo}<div class="bf-scan-body"><div class="bf-scan-price">${r.price != null ? money(r.price) : "—"}</div>
    ${facts ? `<div class="bf-scan-facts">${facts}${status ? ` <span class="bf-dot">·</span> ${status}` : ""}</div>` : status ? `<div class="bf-scan-facts">${status}</div>` : ""}
    <div class="bf-scan-addr">${esc(r.address)}</div>
    <div class="bf-scan-meta">${pill}${rent}${cfHtml}${hoa}</div></div>`;
}

/** A scan that should take over the results column (started, running, or finished with something to show). */
export function scanHasView(s: Pick<ScanState, "status" | "scanned" | "matched" | "page">): boolean {
  if (s.status === "idle") return false;
  if (s.status === "running" || s.status === "estimating" || s.status === "done") return true;
  return s.scanned > 0 || s.matched > 0 || s.page > 0;
}
