/**
 * The saved-listings dataset behind the "Top scored" view.
 *
 * Pure functions over a plain map so they are unit-testable; the service worker owns the in-memory map and persists it
 * to chrome.storage.local under the key "saved". One compact record per listing (~400 bytes), capped at MAX_SAVED.
 */
import { countyHint } from "./geo";
import { compareScores } from "./score-label";
import { scoreInvest, type InvestAssumptions, type InvestSortKey, investSortValue } from "./invest";
import type { LandCheck, Listing } from "./types";

export type CountyKey = "fayette" | "madison";
export type TypeKey = "house" | "townhome" | "condo" | "multi" | "land" | "manufactured" | "other";
export type Stage = "quick" | "land" | "full";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_DAYS = 7;
export const MAX_SAVED = 10000;
export const MAX_HISTORY = 24;
export const SAVED_KEY = "saved";
export const FINALS_KEY = "finals";

/** One observed list price. Zillow's own price history is not fetched; this is every price this browser has seen. */
export interface PricePoint {
  t: number;
  price: number;
}

export interface SavedListing {
  key: string;
  zpid?: string;
  address?: string;
  county: CountyKey;
  type: TypeKey;
  price: number;
  expected: number;
  /** (expected − list) / expected. Positive = listed under the expected price. */
  gap: number;
  score: number;
  confidence: "high" | "medium" | "low";
  reason: string;
  lat?: number;
  lon?: number;
  url: string;
  status?: string;
  /** quick = comps/Zestimate only; land = flood/soils/EPA/parcel checked; full = slope checked or skipped too. */
  stage: Stage;
  /** All checks finished (or failed). false = provisional: land or slope checks were still running. */
  final: boolean;
  firstSeen: number;
  lastSeen: number;
  // Fields the Top scored filters (and the export) use. Optional: records saved by older versions lack some.
  city?: string;
  zip?: string;
  /** Zillow's homeType as seen, e.g. SINGLE_FAMILY. */
  homeType?: string;
  beds?: number;
  baths?: number;
  zestimate?: number;
  sqft?: number;
  /** Lot size in acres (Zillow's lot size, else the parcel's). */
  acres?: number;
  /** Days on Zillow when last seen. */
  dom?: number;
  /** FEMA flood zone, e.g. "X" or "AE". */
  floodZone?: string;
  /** In a Special Flood Hazard Area. */
  sfha?: boolean;
  floodway?: boolean;
  slopePct?: number;
  soil?: string;
  septic?: string;
  /** Nearest EPA site within the search radius. */
  epaCount?: number;
  epaNearestMi?: number;
  epaNearest?: string;
  /** Road frontage: true / false, absent = unknown. */
  frontage?: boolean;
  parcelId?: string;
  /** Observed list prices, oldest first; a point is added only when the price changes. */
  priceHistory?: PricePoint[];
  // Investment / rental (optional until a rent estimate exists).
  rent?: number;
  rentSource?: string;
  rentRatio?: number;
  /** "1.12%" display form, kept so older rows still show a ratio if needed. */
  ratioPct?: string;
  onePct?: "pass" | "near" | "fail";
  grossYield?: number;
  cashFlow?: number;
  investScore?: number;
  units?: number;
}

export type SavedMap = Record<string, SavedListing>;

export const TYPE_LABELS: Record<TypeKey, string> = {
  house: "House",
  townhome: "Townhome",
  condo: "Condo",
  multi: "Multi-family",
  land: "Land / lot",
  manufactured: "Manufactured",
  other: "Other",
};

export function classifyType(homeType?: string, propertyClass?: string): TypeKey {
  const t = (homeType ?? "").toUpperCase();
  if (t === "SINGLE_FAMILY") return "house";
  if (t === "TOWNHOUSE") return "townhome";
  if (t === "CONDO" || t === "APARTMENT") return "condo";
  if (t === "MULTI_FAMILY") return "multi";
  if (t === "LOT" || t === "LAND") return "land";
  if (t === "MANUFACTURED") return "manufactured";
  if (t) return "other";
  if (propertyClass === "land") return "land";
  if (propertyClass === "M") return "multi";
  if (propertyClass === "R") return "house";
  return "other";
}

/** The parcel record is authoritative; before the land check, a bounding-box guess. Anything else is not saved. */
export function countyOf(lat?: number, lon?: number, parcelCounty?: string): CountyKey | undefined {
  if (parcelCounty === "fayette" || parcelCounty === "madison") return parcelCounty;
  if (lat == null || lon == null) return undefined;
  return countyHint(lat, lon);
}

/** Sold and rental results show up on "recently sold" searches and in similar-homes strips; they are not buys. */
export function isForSale(status?: string): boolean {
  return !status || !/SOLD|RENT|OTHER/i.test(status);
}

/** Enough of a listing to resume a land/slope check for a saved (possibly off-page) record. */
export function listingFromSaved(s: SavedListing): Listing {
  return {
    key: s.key,
    zpid: s.zpid,
    address: s.address,
    city: s.city,
    zip: s.zip,
    url: s.url,
    lat: s.lat,
    lon: s.lon,
    listPrice: s.price,
    zestimate: s.zestimate,
    livingAreaSqft: s.sqft,
    lotAcres: s.acres,
    homeType: s.homeType,
    daysOnMarket: s.dom,
    beds: s.beds,
    baths: s.baths,
    status: s.status,
  };
}

export function zillowUrl(l: { url?: string; zpid?: string }): string {
  if (l.url) return /^https?:/.test(l.url) ? l.url : `https://www.zillow.com${l.url.startsWith("/") ? "" : "/"}${l.url}`;
  return l.zpid ? `https://www.zillow.com/homedetails/${l.zpid}_zpid/` : "https://www.zillow.com/";
}

export interface ScoredInput {
  listing: Listing;
  parcelCounty?: string;
  land?: LandCheck;
  assumptions?: InvestAssumptions;
  score: { score: number; confidence: "high" | "medium" | "low"; gap: number; expected: number; reason: string };
  stage: Stage;
  final: boolean;
}

/** Build a compact record, or undefined when the listing should not be saved (not for sale, not in either county). */
export function toRecord(input: ScoredInput, now: number): SavedListing | undefined {
  const { listing: l, score: s } = input;
  if (!isForSale(l.status) || !l.listPrice || s.score < 0) return undefined;
  const county = countyOf(l.lat, l.lon, input.parcelCounty);
  if (!county) return undefined;
  const land = input.land;
  const epa = land?.epaSites?.length ? [...land.epaSites].sort((a, b) => a.distanceMi - b.distanceMi) : [];
  return {
    key: l.key,
    zpid: l.zpid,
    address: l.address,
    county,
    type: classifyType(l.homeType, l.propertyClass),
    price: Math.round(l.listPrice),
    expected: Math.round(s.expected),
    gap: Math.round(s.gap * 1000) / 1000,
    score: s.score,
    confidence: s.confidence,
    reason: s.reason.length > 140 ? `${s.reason.slice(0, 137)}…` : s.reason,
    lat: l.lat != null ? Math.round(l.lat * 1e5) / 1e5 : undefined,
    lon: l.lon != null ? Math.round(l.lon * 1e5) / 1e5 : undefined,
    url: zillowUrl(l),
    status: l.status && l.status !== "FOR_SALE" ? l.status : undefined,
    stage: input.stage,
    final: input.final,
    firstSeen: now,
    lastSeen: now,
    city: l.city,
    zip: l.zip,
    homeType: l.homeType,
    beds: l.beds,
    baths: l.baths,
    zestimate: l.zestimate ? Math.round(l.zestimate) : undefined,
    sqft: l.livingAreaSqft ? Math.round(l.livingAreaSqft) : undefined,
    acres: l.lotAcres != null ? Math.round(l.lotAcres * 1000) / 1000 : land?.parcel?.acres,
    dom: l.daysOnMarket,
    floodZone: land?.flood?.zone,
    sfha: land?.flood?.sfha,
    floodway: land?.flood?.floodway,
    slopePct: land?.slopePct != null ? Math.round(land.slopePct * 10) / 10 : undefined,
    soil: land?.soil?.name,
    septic: land?.soil?.septic,
    epaCount: land ? epa.length : undefined,
    epaNearestMi: epa[0] ? Math.round(epa[0].distanceMi * 100) / 100 : undefined,
    epaNearest: epa[0]?.name,
    frontage: typeof land?.roadFrontage === "boolean" ? land.roadFrontage : undefined,
    parcelId: land?.parcel?.id,
    priceHistory: [{ t: now, price: Math.round(l.listPrice) }],
    ...investFields(l, land, input.assumptions),
  };
}

function investFields(l: Listing, land: LandCheck | undefined, assumptions?: InvestAssumptions): Partial<SavedListing> {
  const inv = scoreInvest({
    listPrice: l.listPrice!,
    rentZestimate: l.rentZestimate,
    unitRents: l.unitRents,
    units: l.units,
    acsRent: land?.acsRent,
    taxAnnual: l.taxAnnual,
    taxAssessedValue: l.taxAssessedValue,
    propertyTaxRate: l.propertyTaxRate,
    assumptions,
  });
  if (!inv) return {};
  return {
    rent: inv.rent,
    rentSource: inv.rentSource,
    rentRatio: Math.round(inv.ratio * 1e6) / 1e6,
    ratioPct: inv.ratioPct,
    onePct: inv.onePct,
    grossYield: Math.round(inv.grossYield * 1e4) / 1e4,
    cashFlow: Math.round(inv.cashFlow),
    investScore: inv.investScore,
    units: inv.unitsUsed > 1 ? inv.unitsUsed : l.units,
  };
}

/** Union of two price histories: sorted by time, a point dropped when the price did not change from the one before. */
export function mergeHistory(a: PricePoint[] = [], b: PricePoint[] = []): PricePoint[] {
  const all = [...a, ...b].filter((p) => Number.isFinite(p.t) && Number.isFinite(p.price)).sort((x, y) => x.t - y.t);
  const out: PricePoint[] = [];
  for (const p of all) if (!out.length || out[out.length - 1].price !== p.price) out.push({ t: p.t, price: p.price });
  return out.length > MAX_HISTORY ? [out[0], ...out.slice(out.length - (MAX_HISTORY - 1))] : out;
}

/** Fields a later, thinner record (e.g. a quick pass before the land checks) must not erase. */
const DETAIL_KEYS = [
  "city", "zip", "homeType", "beds", "baths", "zestimate", "sqft", "acres", "rent", "rentSource", "rentRatio", "ratioPct", "onePct", "grossYield", "cashFlow", "investScore", "units", "dom", "floodZone", "sfha", "floodway", "slopePct", "soil", "septic",
  "epaCount", "epaNearestMi", "epaNearest", "frontage", "parcelId",
] as const;

/** Insert or update. firstSeen is kept; lastSeen moves to now; a later stage is never replaced by an earlier one. */
export function upsert(map: SavedMap, rec: SavedListing): SavedListing {
  const prev = map[rec.key];
  const rank: Record<Stage, number> = { quick: 0, land: 1, full: 2 };
  const stage = prev && rank[prev.stage] > rank[rec.stage] ? prev.stage : rec.stage;
  const next: SavedListing = { ...rec, stage, firstSeen: prev?.firstSeen ?? rec.firstSeen };
  if (prev) {
    const bag = next as unknown as Record<string, unknown>;
    for (const k of DETAIL_KEYS) if (bag[k] === undefined && prev[k] !== undefined) bag[k] = prev[k];
    next.priceHistory = mergeHistory(prev.priceHistory, rec.priceHistory);
  }
  map[rec.key] = next;
  return next;
}

export function isStale(rec: Pick<SavedListing, "lastSeen">, now: number, days = STALE_DAYS): boolean {
  return now - rec.lastSeen >= days * DAY_MS;
}

/** Keep the newest `max` records (by lastSeen); among ties the higher score survives. Returns how many were dropped. */
export function prune(map: SavedMap, max = MAX_SAVED): number {
  const all = Object.values(map);
  if (all.length <= max) return 0;
  all.sort((a, b) => b.lastSeen - a.lastSeen || b.score - a.score);
  const doomed = all.slice(max);
  for (const r of doomed) delete map[r.key];
  return doomed.length;
}

export interface Filters {
  county: "all" | CountyKey;
  /** Property types to include; empty = every type (Zillow's default). */
  types: TypeKey[];
  /** City name, case-insensitive; "" = any. */
  city: string;
  /** One or more 5-digit ZIP codes separated by commas or spaces; "" = any. */
  zip: string;
  minPrice?: number;
  maxPrice?: number;
  /** Minimum bedrooms / bathrooms (Zillow's "1+, 2+, ..."). */
  minBeds?: number;
  minBaths?: number;
  /** Lot size in acres. */
  minLot?: number;
  maxLot?: number;
  /** Listed on Zillow for at most this many days. */
  maxDom?: number;
  showStale: boolean;
  /** Only listings that meet the 1% rule (monthly rent / price >= 1%). */
  onePctOnly?: boolean;
  sort?: SortKey;
}

export type SortKey = "bargain" | "invest" | "rentRatio" | "cashFlow";

export const DEFAULT_FILTERS: Filters = { county: "all", types: [], city: "", zip: "", showStale: false, onePctOnly: false, sort: "bargain" };
export const DEFAULT_SORT: SortKey = "bargain";

const TYPE_KEYS = Object.keys(TYPE_LABELS) as TypeKey[];
const numOrUndef = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** Read saved filter state of any past version (the first release had a single `type`); unknown junk falls back to defaults. */
export function normalizeFilters(raw: unknown): Filters {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const types = (Array.isArray(r.types) ? r.types : typeof r.type === "string" && r.type !== "all" ? [r.type] : []).filter(
    (x): x is TypeKey => TYPE_KEYS.includes(x as TypeKey),
  );
  return {
    county: r.county === "fayette" || r.county === "madison" ? r.county : "all",
    types: [...new Set(types)],
    city: typeof r.city === "string" ? r.city.slice(0, 80) : "",
    zip: typeof r.zip === "string" ? r.zip.slice(0, 80) : "",
    minPrice: numOrUndef(r.minPrice),
    maxPrice: numOrUndef(r.maxPrice),
    minBeds: numOrUndef(r.minBeds),
    minBaths: numOrUndef(r.minBaths),
    minLot: numOrUndef(r.minLot),
    maxLot: numOrUndef(r.maxLot),
    maxDom: numOrUndef(r.maxDom),
    showStale: r.showStale === true,
    onePctOnly: r.onePctOnly === true,
    sort: r.sort === "invest" || r.sort === "rentRatio" || r.sort === "cashFlow" || r.sort === "bargain" ? r.sort : "bargain",
  };
}

export function zipList(zip: string): string[] {
  return zip.split(/[\s,;]+/).map((z) => z.trim().replace(/-\d{4}$/, "")).filter((z) => /^\d{5}$/.test(z));
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/** City from the record, else the second comma-separated part of the address ("107 Loch Lomond Dr, Lexington, KY 40517"). */
export function cityOf(r: Pick<SavedListing, "city" | "address">): string | undefined {
  if (r.city) return r.city;
  const parts = r.address?.split(",").map((s) => s.trim());
  return parts && parts.length >= 3 ? parts[parts.length - 2] : undefined;
}

export function zipOfRecord(r: Pick<SavedListing, "zip" | "address">): string | undefined {
  return r.zip ?? r.address?.match(/\b(\d{5})(?:-\d{4})?\s*$/)?.[1];
}

/** Days on Zillow now: the count when last seen plus the days since. */
export function domNow(r: Pick<SavedListing, "dom" | "lastSeen">, now: number): number | undefined {
  return r.dom == null ? undefined : r.dom + Math.max(0, Math.floor((now - r.lastSeen) / DAY_MS));
}

/**
 * Whether a record passes the filters other than stale. A bound on a field the record lacks (a record saved before the
 * field existed, or a lot with no bedrooms) excludes it, the way Zillow's own bed/bath/lot filters do.
 */
export function matchesFilters(r: SavedListing, f: Filters, now: number): boolean {
  if (r.score < 0) return false;
  if (f.county !== "all" && r.county !== f.county) return false;
  if (f.types.length && !f.types.includes(r.type)) return false;
  if (f.city.trim()) {
    const c = cityOf(r);
    if (!c || norm(c) !== norm(f.city)) return false;
  }
  const zips = zipList(f.zip);
  if (zips.length) {
    const z = zipOfRecord(r);
    if (!z || !zips.includes(z)) return false;
  }
  if (f.minPrice != null && r.price < f.minPrice) return false;
  if (f.maxPrice != null && r.price > f.maxPrice) return false;
  if (f.minBeds != null && !(r.beds != null && r.beds >= f.minBeds)) return false;
  if (f.minBaths != null && !(r.baths != null && r.baths >= f.minBaths)) return false;
  if (f.minLot != null && !(r.acres != null && r.acres >= f.minLot - 1e-9)) return false;
  if (f.maxLot != null && !(r.acres != null && r.acres <= f.maxLot + 1e-9)) return false;
  if (f.maxDom != null) {
    const d = domNow(r, now);
    if (d == null || d > f.maxDom) return false;
  }
  if (f.onePctOnly && r.onePct !== "pass") return false;
  return true;
}

export interface Ranked {
  rows: SavedListing[];
  total: number;
  stale: number;
  /** Records that match the filters but are hidden because they are stale. */
  hiddenStale: number;
}


export function compareSaved(a: SavedListing, b: SavedListing, sort: SortKey = "bargain"): number {
  if (sort === "bargain") return compareScores(a, b);
  const av = investSortValue(sort as InvestSortKey, a);
  const bv = investSortValue(sort as InvestSortKey, b);
  const aMissing = av == null;
  const bMissing = bv == null;
  if (aMissing !== bMissing) return aMissing ? 1 : -1;
  if (av != null && bv != null && av !== bv) return bv - av;
  return compareScores(a, b);
}

/** Filter and rank the whole saved dataset: score desc, then gap desc, then most recently seen. */
export function rankSaved(map: SavedMap | SavedListing[], f: Filters, now: number): Ranked {
  const all = Array.isArray(map) ? map : Object.values(map);
  const matches = all.filter((r) => matchesFilters(r, f, now));
  const staleCount = matches.filter((r) => isStale(r, now)).length;
  const rows = matches
    .filter((r) => f.showStale || !isStale(r, now))
    .sort((a, b) => compareSaved(a, b, f.sort ?? "bargain"));
  return { rows, total: all.length, stale: all.filter((r) => isStale(r, now)).length, hiddenStale: f.showStale ? 0 : staleCount };
}

/** Distinct cities in the dataset, most common first, for the city box's suggestions. */
export function citiesIn(map: SavedMap | SavedListing[]): string[] {
  const all = Array.isArray(map) ? map : Object.values(map);
  const n = new Map<string, number>();
  for (const r of all) {
    const c = cityOf(r);
    if (c) n.set(c, (n.get(c) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([c]) => c);
}

export function ageLabel(rec: Pick<SavedListing, "lastSeen">, now: number): string {
  const d = Math.floor((now - rec.lastSeen) / DAY_MS);
  if (d <= 0) return "seen today";
  return d === 1 ? "seen yesterday" : `seen ${d} days ago`;
}
