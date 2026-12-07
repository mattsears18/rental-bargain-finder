import type { Listing } from "../lib/types";

export interface PageSnapshot {
  current?: Listing;
  results: Listing[];
  url: string;
  title?: string;
  /** Where the results came from, for debugging and tests. */
  source?: { json: number; dom: number; fresh: boolean; xhr: number };
}

type Obj = Record<string, unknown>;

function money(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  if (typeof v === "string") {
    const suffix = v.trim().match(/^\$?\s*([\d,]*\.?\d+)\s*([KM])\b/i);
    if (suffix) {
      const base = Number(suffix[1].replace(/,/g, ""));
      const n = base * (/k/i.test(suffix[2]) ? 1e3 : 1e6);
      return Number.isFinite(n) && n > 0 ? n : undefined;
    }
    const n = Number(v.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function acresFrom(value: unknown, unit: unknown): number | undefined {
  const v = num(value);
  if (v == null || v <= 0) return undefined;
  return /sq/i.test(String(unit ?? "")) ? v / 43560 : v;
}

function fmtAddress(street: unknown, city: unknown, state: unknown, zip: unknown): string | undefined {
  const tail = [state, zip].filter(Boolean).join(" ");
  return [street, city, tail].filter(Boolean).join(", ") || undefined;
}

/**
 * One Zillow property object. Handles the three real shapes:
 *  - searchPageState listResults items ({zpid, unformattedPrice, latLong, hdpData.homeInfo, ...})
 *  - the data-hdp-srp-context homeInfo on a card ({zpid, price, latitude, longitude, zestimate, daysOnZillow, priceChange, ...})
 *  - detail gdpClientCache property ({zpid, price, zestimate, address{}, latitude, resoFacts, priceHistory?, ...})
 */

function unitsOf(o: Obj): number | undefined {
  const n = num(o.unitCount ?? o.numberOfUnitsTotal ?? o.numberOfUnits ?? (o.resoFacts as Obj | undefined)?.atUnitCount ?? (o.resoFacts as Obj | undefined)?.unitCount);
  return n != null && n >= 1 && n <= 200 ? Math.round(n) : undefined;
}

function unitRentsOf(o: Obj): number[] | undefined {
  const raw = o.unitRents ?? o.unitRentList ?? (o.resoFacts as Obj | undefined)?.unitRents;
  if (!Array.isArray(raw)) return undefined;
  const rents = raw.map((x) => money(typeof x === "object" && x ? (x as Obj).rent ?? (x as Obj).price ?? x : x)).filter((n): n is number => n != null);
  return rents.length ? rents : undefined;
}


/**
 * Normalize a Zillow HOA fee to dollars per month.
 * Prefer monthlyHoaFee (already monthly). Otherwise hoaFee / associationFee with
 * hoaFeeFrequency / associationFeeFrequency (monthly, quarterly, semi-annually, annually).
 * Amounts in strings like "$250/mo" or "$1,200/year" are parsed too.
 */
export function parseHoaMonthly(o: Obj | undefined): number | undefined {
  if (!o) return undefined;
  const reso = (o.resoFacts && typeof o.resoFacts === "object" ? (o.resoFacts as Obj) : undefined) ?? o;
  const monthly = money(o.monthlyHoaFee) ?? money(reso.monthlyHoaFee);
  if (monthly) return monthly;
  const raw = o.hoaFee ?? reso.hoaFee ?? o.associationFee ?? reso.associationFee ?? o.hoaFeeTotal ?? reso.hoaFeeTotal;
  const freq = o.hoaFeeFrequency ?? reso.hoaFeeFrequency ?? o.associationFeeFrequency ?? reso.associationFeeFrequency ?? o.associationFrequency ?? reso.associationFrequency;
  return feeToMonthly(raw, freq);
}

function feeToMonthly(raw: unknown, freq: unknown): number | undefined {
  if (raw == null || raw === "") return undefined;
  const s = typeof raw === "string" ? raw : "";
  const amount = money(raw) ?? (typeof raw === "number" && raw > 0 ? raw : undefined);
  if (amount == null) return undefined;
  const hint = `${s} ${freq ?? ""}`.toLowerCase();
  if (/one[- ]?time|once/.test(hint)) return undefined;
  if (/\/?\s*(years?|annu|yr\b)/.test(hint)) return amount / 12;
  if (/\/?\s*quarter/.test(hint)) return amount / 3;
  if (/semi[- ]?annual|twice\s*(a|per)\s*year|bi-?annual/.test(hint)) return amount / 6;
  if (/\/?\s*week/.test(hint)) return (amount * 52) / 12;
  // monthly, /mo, or no frequency (Zillow monthlyHoaFee, Redfin HOA/MONTH, hoaFeeTotal)
  return amount;
}

function taxRateOf(o: Obj): number | undefined {
  const n = num(o.propertyTaxRate ?? o.taxRate);
  return n != null && n > 0 && n < 20 ? n : undefined;
}

function bedsBaths(v: unknown): number | undefined {
  const n = num(v);
  return n != null && n >= 0 && n < 100 ? n : undefined;
}

export function fromZillowObj(o: Obj, fallbackKey?: string): Listing | undefined {
  const hdp = (o.hdpData as { homeInfo?: Obj } | undefined)?.homeInfo ?? undefined;
  const info: Obj = { ...(hdp ?? {}), ...o };
  const zpid = info.zpid != null ? String(info.zpid) : undefined;
  const ll = o.latLong as { latitude?: number; longitude?: number } | undefined;
  const lat = num(ll?.latitude ?? info.latitude ?? info.lat);
  const lon = num(ll?.longitude ?? info.longitude ?? info.lng ?? info.lon);
  const price =
    money(o.unformattedPrice) ?? money(info.price) ?? money(info.priceForHDP) ?? money((o.price as Obj | undefined)?.value);
  const zestimate = money(info.zestimate);
  let address: string | undefined;
  let zip: string | undefined;
  let city: string | undefined;
  let state: string | undefined;
  if (typeof o.address === "string") {
    address = o.address;
    zip = typeof o.addressZipcode === "string" ? o.addressZipcode : undefined;
    city = typeof o.addressCity === "string" ? o.addressCity : undefined;
    state = typeof o.addressState === "string" ? o.addressState : undefined;
  } else if (o.address && typeof o.address === "object") {
    const a = o.address as Obj;
    address = fmtAddress(a.streetAddress, a.city, a.state, a.zipcode);
    zip = a.zipcode ? String(a.zipcode) : undefined;
    city = a.city ? String(a.city) : undefined;
    state = a.state ? String(a.state) : undefined;
  } else if (info.streetAddress) {
    address = fmtAddress(info.streetAddress, info.city, info.state, info.zipcode);
    zip = info.zipcode ? String(info.zipcode) : undefined;
    city = info.city ? String(info.city) : undefined;
    state = info.state ? String(info.state) : undefined;
  }
  const living = num(info.livingArea ?? info.area ?? info.livingAreaValue);
  const lotAcres =
    acresFrom(info.lotAreaValue, info.lotAreaUnit ?? info.lotAreaUnits) ??
    (num(info.lotSize) ? num(info.lotSize)! / 43560 : undefined);
  const cuts: NonNullable<Listing["priceCuts"]> = [];
  // priceChange is signed: negative = a cut (homeInfo and detail property).
  const pc = num(info.priceChange ?? info.priceReduction);
  if (pc != null && pc < 0) cuts.push({ amount: Math.abs(pc) });
  else if (typeof info.priceReduction === "string" && money(info.priceReduction)) cuts.push({ amount: money(info.priceReduction)! });
  const vd = o.variableData as { type?: string; text?: string } | undefined;
  if (!cuts.length && vd?.type === "PRICE_REDUCTION" && vd.text) {
    const amt = money(vd.text);
    if (amt) cuts.push({ amount: amt });
  }
  let originalList: number | undefined;
  let listedOn: string | undefined;
  const hist = info.priceHistory;
  if (Array.isArray(hist)) {
    const rows = (hist as Obj[])
      .map((r) => ({ event: String(r.event ?? ""), price: money(r.price), date: String(r.date ?? "") }))
      .filter((r) => r.price);
    const chron = [...rows].sort((a, b) => a.date.localeCompare(b.date));
    const hasEvents = chron.some((r) => r.event);
    let run: typeof chron = [];
    if (hasEvents) {
      // Current listing run = rows since the last "Listed for sale".
      let start = -1;
      chron.forEach((r, i) => /listed for sale/i.test(r.event) && (start = i));
      if (start >= 0) run = chron.slice(start).filter((r, i) => i === 0 || /price change|price cut|reduc/i.test(r.event));
    } else {
      // Zillow's embedded JSON history has dates and prices but no events: treat rows after the
      // last sale (or within the past year) as the current listing run.
      const soldOn = typeof info.dateSoldString === "string" && info.dateSoldString ? info.dateSoldString : undefined;
      const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
      const cutoff = soldOn && soldOn > yearAgo ? soldOn : yearAgo;
      run = chron.filter((r) => r.date > cutoff);
    }
    if (run.length) {
      originalList = run[0].price;
      listedOn = run[0].date;
      cuts.length = 0;
      for (let i = 1; i < run.length; i++)
        if (run[i].price! < run[i - 1].price!) cuts.push({ amount: run[i - 1].price! - run[i].price!, date: run[i].date });
    }
  }
  let dom = num(info.daysOnZillow ?? info.daysOnMarket);
  if (dom == null && num(info.secondsOnZillow) != null) dom = Math.floor(num(info.secondsOnZillow)! / 86400);
  if (dom == null && listedOn && /^\d{4}-\d{2}-\d{2}$/.test(listedOn))
    dom = Math.max(0, Math.floor((Date.now() - Date.parse(listedOn)) / 864e5));
  const rawUrl = typeof o.detailUrl === "string" ? o.detailUrl : typeof o.url === "string" ? o.url : undefined;
  const url = rawUrl && rawUrl.startsWith("/") ? `https://www.zillow.com${rawUrl}` : rawUrl;
  if (!zpid && lat == null && !price) return undefined;
  if (!price && lat == null) return undefined;
  const status =
    typeof info.homeStatus === "string" ? info.homeStatus : typeof o.statusType === "string" ? (o.statusType as string) : undefined;
  const homeType = String(info.homeType ?? "").toUpperCase();
  return {
    homeType: homeType || undefined,
    key: zpid ? `zpid:${zpid}` : fallbackKey ?? `loc:${lat},${lon},${address ?? ""}`,
    url,
    zpid,
    address,
    city,
    state,
    zip,
    lat,
    lon,
    listPrice: price,
    zestimate,
    livingAreaSqft: living && living > 0 ? living : undefined,
    lotAcres,
    daysOnMarket: dom,
    beds: bedsBaths(info.beds ?? info.bedrooms),
    baths: bedsBaths(info.baths ?? info.bathrooms),
    rentZestimate: money(info.rentZestimate ?? info.rentZestimateLow ?? o.rentZestimate),
    unitRents: unitRentsOf(info) ?? unitRentsOf(o),
    units: unitsOf(info) ?? unitsOf(o),
    taxAnnual: money(info.taxPaid ?? info.annualTax ?? info.taxAnnualAmount ?? info.propertyTaxes),
    taxAssessedValue: money(info.taxAssessedValue),
    propertyTaxRate: taxRateOf(info) ?? taxRateOf(o),
    hoaMonthly: parseHoaMonthly(info) ?? parseHoaMonthly(o),
    photoUrl: typeof o.imgSrc === "string" && o.imgSrc.startsWith("http") ? o.imgSrc : typeof info.imgSrc === "string" && info.imgSrc.startsWith("http") ? info.imgSrc : undefined,
    statusText: typeof o.statusText === "string" ? o.statusText : typeof info.statusText === "string" ? info.statusText : undefined,
    originalList: originalList ?? money(info.originalList ?? info.listPriceOriginal),
    priceCuts: cuts.length ? cuts : undefined,
    description: typeof info.description === "string" ? info.description : undefined,
    status,
  };
}

// ---------- embedded JSON (__NEXT_DATA__) ----------

function nextData(): unknown {
  const el = document.getElementById("__NEXT_DATA__");
  if (!el?.textContent) return undefined;
  try {
    return JSON.parse(el.textContent);
  } catch {
    return undefined;
  }
}

function dig(o: unknown, path: string[]): unknown {
  let cur: unknown = o;
  for (const k of path) {
    if (cur && typeof cur === "object") cur = (cur as Obj)[k];
    else return undefined;
  }
  return cur;
}

function listingsFromSearchResults(sr: Obj | undefined): Listing[] {
  const out: Listing[] = [];
  const seen = new Set<string>();
  if (!sr) return out;
  for (const name of ["listResults", "mapResults"]) {
    const arr = sr[name];
    if (!Array.isArray(arr)) continue;
    for (const r of arr as Obj[]) {
      if (!r || typeof r !== "object") continue;
      const l = fromZillowObj(r);
      if (l && !seen.has(l.key)) {
        seen.add(l.key);
        out.push(l);
      }
    }
  }
  return out;
}

/** Listings from the `listResults` array of a search response (used by "Scan all pages"). */
export function listingsFromResults(results: Obj[]): Listing[] {
  return listingsFromSearchResults({ listResults: results });
}

/** The search Zillow rendered into this document (first page load only; stale after an in-page navigation). */
export function embeddedSearchState(): { queryState?: Obj; totalCount?: number; perPage?: number; totalPages?: number } {
  const sps = dig(nextData(), ["props", "pageProps", "searchPageState"]) as Obj | undefined;
  if (!sps) return {};
  const sl = dig(sps, ["cat1", "searchList"]) as Obj | undefined;
  const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : undefined);
  return { queryState: sps.queryState as Obj | undefined, totalCount: n(sl?.totalResultCount), perPage: n(sl?.resultsPerPage), totalPages: n(sl?.totalPages) };
}

function searchListings(data: unknown): Listing[] {
  return listingsFromSearchResults(dig(data, ["props", "pageProps", "searchPageState", "cat1", "searchResults"]) as Obj | undefined);
}

/**
 * Listings in a search response body that Zillow already sent to this page (the async-create-search-page-state
 * response behind a map pan, zoom or filter change: cat1.searchResults.mapResults / listResults). Anything that is not
 * that JSON (a bot-check page, an error) yields [].
 */
export function parseSearchResponse(text: string): Listing[] {
  if (typeof text !== "string" || text.length < 2 || text.trimStart()[0] !== "{") return [];
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const sr =
    (dig(data, ["cat1", "searchResults"]) as Obj | undefined) ??
    (dig(data, ["searchResults"]) as Obj | undefined) ??
    (dig(data, ["props", "pageProps", "searchPageState", "cat1", "searchResults"]) as Obj | undefined);
  return listingsFromSearchResults(sr);
}

// Listings from search responses the page itself received (see content/hook.ts). Kept for the current search only.
const xhrBuf = new Map<string, { listing: Listing; at: number }>();
const XHR_CARRY_MS = 4000; // a response can land just before the SPA URL change that belongs to it

/** Called with a response body the page already received. Returns how many listings it carried. */
export function ingestSearchResponse(text: string, now = Date.now()): number {
  const found = parseSearchResponse(text);
  for (const l of found) {
    const prev = xhrBuf.get(l.key);
    xhrBuf.set(l.key, { listing: prev ? merge(prev.listing, l) : l, at: now });
  }
  return found.length;
}


/** HOA dollars per month from visible listing facts, when the embedded JSON has none. */
export function hoaFromDom(root: ParentNode = typeof document !== "undefined" ? document : (undefined as unknown as ParentNode)): number | undefined {
  if (!root) return undefined;
  const el = root as unknown as { innerText?: string; textContent?: string | null; body?: { innerText?: string; textContent?: string | null } };
  const text = (el.innerText || el.textContent || el.body?.innerText || el.body?.textContent || "").toString();
  const patterns = [
    /HOA(?:\s*fee)?(?:\s*dues)?\s*[:\-]?\s*\$\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*mo(?:nth)?|a month|per month|monthly)?/i,
    /\$\s*([\d,]+(?:\.\d+)?)\s*(?:\/\s*mo(?:nth)?|monthly)\s*(?:in\s+)?HOA/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const n = Number(m[1].replace(/,/g, ""));
    if (n > 0 && n < 20_000) return n;
  }
  return undefined;
}

function detailListing(data: unknown): Listing | undefined {
  const raw = dig(data, ["props", "pageProps", "componentProps", "gdpClientCache"]);
  let cache: unknown = raw;
  if (typeof raw === "string") {
    try {
      cache = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!cache || typeof cache !== "object") return undefined;
  for (const v of Object.values(cache as Obj)) {
    const prop = (v as { property?: Obj } | undefined)?.property;
    if (prop && prop.zpid != null) return fromZillowObj(prop);
  }
  return undefined;
}

// ---------- DOM ----------

const CARD_SELECTOR = [
  "article[data-testid='property-card']",
  "article[data-test='property-card']",
  "[data-testid='property-card']",
  "[data-test='property-card']",
  "article[id^='zpid_']",
  "li[id^='zpid_']",
  "[class*='StyledPropertyCard']",
  "[data-bf-card]",
].join(",");

function cardNodes(): Element[] {
  const nodes = new Set<Element>();
  document.querySelectorAll(CARD_SELECTOR).forEach((n) => nodes.add(n));
  // Prefer the outermost card node when Zillow nests matching wrappers.
  return [...nodes].filter((n) => ![...nodes].some((o) => o !== n && o.contains(n)));
}

/**
 * The element to hide for a search-result card: the wrapping <li> when it holds this one
 * card (so the results grid reflows), otherwise the card itself.
 */
export function cardHideTarget(el: Element): HTMLElement {
  const li = el.closest("li");
  if (li) {
    const cards = li.querySelectorAll("article[data-testid='property-card'], article[data-test='property-card'], article[id^='zpid_'], [data-test='property-card'], [data-bf-card]");
    if (cards.length <= 1) return li as HTMLElement;
  }
  return (el.closest("[class*='StyledPropertyCard']") as HTMLElement | null) ?? (el as HTMLElement);
}

function cardListing(el: Element): Listing | undefined {
  const idZpid = el.id?.match(/^zpid_(\d+)$/)?.[1];
  const href = (el.querySelector("a[href*='_zpid']") as HTMLAnchorElement | null)?.href;
  const zpid = idZpid ?? href?.match(/(\d+)_zpid/)?.[1];
  let fromCtx: Listing | undefined;
  const ctx = el.getAttribute("data-hdp-srp-context");
  if (ctx) {
    try {
      const parsed = JSON.parse(decodeURIComponent(ctx)) as { zpid?: string; homeInfo?: Obj };
      if (parsed.homeInfo) fromCtx = fromZillowObj({ ...parsed.homeInfo, zpid: parsed.homeInfo.zpid ?? parsed.zpid });
    } catch {
      // fall through to text parsing
    }
  }
  const priceText = el.querySelector("[data-testid='property-card-price'], [data-test='property-card-price'], [data-bf-price]")?.textContent;
  const address = el.querySelector("address, [data-test='property-card-addr'], [data-bf-address]")?.textContent?.trim() ?? undefined;
  const lat = num(el.getAttribute("data-lat"));
  const lon = num(el.getAttribute("data-lon"));
  const base: Listing | undefined =
    fromCtx ??
    (zpid || money(priceText)
      ? {
          key: zpid ? `zpid:${zpid}` : `dom:${address ?? ""}:${money(priceText) ?? ""}`,
          zpid,
          lat,
          lon,
        }
      : undefined);
  if (!base) return undefined;
  const merged: Listing = {
    ...base,
    url: base.url ?? href,
    zpid: base.zpid ?? zpid,
    address: base.address ?? address,
    listPrice: base.listPrice ?? money(priceText),
    zestimate: base.zestimate ?? money(el.getAttribute("data-zestimate") ?? el.querySelector("[data-bf-zestimate]")?.textContent),
  };
  if (zpid && !fromCtx) merged.key = `zpid:${zpid}`;
  return merged.listPrice || merged.lat != null ? merged : undefined;
}

function domCards(): { listing: Listing; el: Element }[] {
  const out: { listing: Listing; el: Element }[] = [];
  for (const el of cardNodes()) {
    const listing = cardListing(el);
    if (!listing) continue;
    (el as HTMLElement).dataset.bfKey = listing.key;
    out.push({ listing, el });
  }
  return out;
}

function parsePriceHistoryDom(): Obj[] {
  const rows: Obj[] = [];
  for (const table of [...document.querySelectorAll("table")]) {
    const head = [...table.querySelectorAll("th")].map((t) => t.textContent?.trim().toLowerCase());
    if (!(head.includes("date") && head.includes("event") && head.includes("price"))) continue;
    for (const tr of table.querySelectorAll("tbody tr")) {
      const cells = [...tr.querySelectorAll("td,th")].map((c) => c.textContent?.trim() ?? "");
      if (cells.length < 3) continue;
      const [date, event, priceText] = cells;
      const m = date.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
      const iso = m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : date;
      // The cell reads like "$200,000+60%" or "$294,900$145/sqft": take only the first dollar amount.
      const pm = priceText.match(/\$\s*([\d,]+(?:\.\d+)?)\s*([KM])?/i);
      const price = pm ? Number(pm[1].replace(/,/g, "")) * (pm[2] ? (/k/i.test(pm[2]) ? 1e3 : 1e6) : 1) : undefined;
      if (price) rows.push({ date: iso, event, price });
    }
    if (rows.length) break;
  }
  return rows;
}

function merge(a: Listing, b: Listing): Listing {
  return {
    ...a,
    ...Object.fromEntries(Object.entries(b).filter(([, v]) => v != null && v !== "")),
    key: a.key || b.key,
    priceCuts: b.priceCuts?.length ? b.priceCuts : a.priceCuts,
  } as Listing;
}

// Results seen for the current search. Reset when the search URL changes (pan, filter, pagination).
let accSig = "";
let jsonSig: string | undefined; // the URL the embedded __NEXT_DATA__ belongs to (the first read of this page load)
const acc = new Map<string, Listing>();
/**
 * Every search listing seen this page load, never reset on navigation. A listing modal opened over a search swaps the URL
 * to /homedetails/ without a fresh page-state, so the data for it (lat/lon, rent Zestimate, tax) comes from here.
 */
const seen = new Map<string, Listing>();
const SEEN_MAX = 3000;
function remember(l: Listing) {
  const prev = seen.get(l.key);
  seen.set(l.key, prev ? merge(prev, l) : l);
  if (seen.size > SEEN_MAX) seen.delete(seen.keys().next().value as string);
}

export function readPage(): PageSnapshot {
  const path = location.pathname;
  const isDetail = /\/homedetails\//.test(path);
  const sig = `${path}${location.search}`;
  if (jsonSig === undefined) jsonSig = sig;
  const data = nextData();
  const dom = domCards();
  const domKeys = new Set(dom.map((d) => d.listing.key));
  let json = isDetail ? [] : searchListings(data);

  // The embedded JSON is the first server render. After a pan, filter or page change (an SPA navigation)
  // it is stale, so trust it only on the URL it was rendered for and while every on-screen card is in it.
  const jsonKeys = new Set(json.map((l) => l.key));
  const fresh = sig === jsonSig && (dom.length === 0 ? json.length > 0 : [...domKeys].every((k) => jsonKeys.has(k)));
  if (!fresh) json = [];

  if (sig !== accSig) {
    acc.clear();
    accSig = sig;
    const cutoff = Date.now() - XHR_CARRY_MS;
    for (const [k, v] of xhrBuf) if (v.at < cutoff) xhrBuf.delete(k);
  }
  for (const { listing } of xhrBuf.values()) remember(listing);
  for (const l of json) remember(l);
  for (const { listing } of dom) remember(listing);
  if (!isDetail) {
    for (const { listing } of xhrBuf.values()) acc.set(listing.key, acc.has(listing.key) ? merge(acc.get(listing.key)!, listing) : listing);
    for (const l of json) acc.set(l.key, acc.has(l.key) ? merge(acc.get(l.key)!, l) : l);
    for (const { listing } of dom) {
      const prev = acc.get(listing.key);
      acc.set(listing.key, prev ? merge(prev, listing) : listing);
    }
  }
  let results = isDetail ? dom.map((d) => d.listing) : [...acc.values()];
  results = results.filter((l) => l.listPrice || l.lat != null);

  let current: Listing | undefined;
  if (isDetail) {
    current = detailListing(data);
    const zpidInUrl = path.match(/(\d+)_zpid/)?.[1];
    if (current && zpidInUrl && current.zpid && current.zpid !== zpidInUrl) current = undefined; // stale after client nav
    if (!current) {
      const h1 = document.querySelector("h1")?.textContent?.trim();
      const price = money(document.querySelector("[data-testid='price']")?.textContent);
      const zest = (document.body.textContent ?? "").match(/Zestimate[^\d$]{0,30}(\$[\d,]+)/i);
      if (price || zpidInUrl) {
        current = {
          key: zpidInUrl ? `zpid:${zpidInUrl}` : `dom:${h1 ?? path}`,
          zpid: zpidInUrl,
          address: h1,
          listPrice: price,
          zestimate: zest ? money(zest[1]) : undefined,
          url: location.href,
        };
      }
    }
    if (current) {
      // Listing modal over a search: the search data for this zpid has coordinates, rent and tax the bare DOM lacks.
      const known = seen.get(current.key);
      if (known) current = merge(known, current);
      if (!current.rentZestimate) {
        const rz = (document.body.textContent ?? "").match(/Rent Zestimate[^\d$]{0,40}\$\s*([\d,]+)/i);
        const v = rz && money(rz[1]);
        if (v && v >= 200 && v < 100000) current.rentZestimate = v;
      }

      if (!current.hoaMonthly) {
        const fromDom = hoaFromDom();
        if (fromDom) current.hoaMonthly = fromDom;
      }
      const hist = parsePriceHistoryDom();
      if (hist.length) {
        const withHist = fromZillowObj({ zpid: current.zpid ?? "0", price: current.listPrice ?? 1, priceHistory: hist, latitude: current.lat ?? 0 });
        if (withHist?.priceCuts) current.priceCuts = withHist.priceCuts;
        if (withHist?.originalList) current.originalList = withHist.originalList;
        if (current.daysOnMarket == null && withHist?.daysOnMarket != null) current.daysOnMarket = withHist.daysOnMarket;
      }
      if (!current.zestimate) {
        const z = document.querySelector("[data-testid='primary-zestimate'], [data-testid='zestimate-text']")?.textContent;
        const zm = z && money(z.match(/\$[\d,]+/)?.[0]);
        if (zm) current.zestimate = zm;
      }
      current.url = current.url ?? location.href;
      // The detail page's own cards (similar homes) are context, but the current listing leads the map.
      results = [current, ...results.filter((l) => l.key !== current!.key)];
    }
  }
  return {
    current,
    results,
    url: location.href,
    title: document.title,
    source: { json: json.length, dom: dom.length, fresh, xhr: xhrBuf.size },
  };
}

export function cardElements(): { key: string; el: Element }[] {
  return domCards().map(({ listing, el }) => ({ key: listing.key, el }));
}
