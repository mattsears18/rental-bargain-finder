/**
 * The saved-listings dataset behind the "Top scored" view.
 *
 * Pure functions over a plain map so they are unit-testable; the service worker owns the in-memory map and persists it
 * to chrome.storage.local under the key "saved". One compact record per listing (~400 bytes), capped at MAX_SAVED.
 */
import { countyHint } from "./geo";
import type { Listing } from "./types";

export type CountyKey = "fayette" | "madison";
export type TypeKey = "house" | "condo" | "multi" | "land" | "manufactured" | "other";
export type Stage = "quick" | "land" | "full";

export const DAY_MS = 24 * 60 * 60 * 1000;
export const STALE_DAYS = 7;
export const MAX_SAVED = 2500;
export const SAVED_KEY = "saved";
export const FINALS_KEY = "finals";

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
}

export type SavedMap = Record<string, SavedListing>;

export const TYPE_LABELS: Record<TypeKey, string> = {
  house: "House",
  condo: "Condo / townhome",
  multi: "Multi-family",
  land: "Land / lot",
  manufactured: "Manufactured",
  other: "Other",
};

export function classifyType(homeType?: string, propertyClass?: string): TypeKey {
  const t = (homeType ?? "").toUpperCase();
  if (t === "SINGLE_FAMILY") return "house";
  if (t === "TOWNHOUSE" || t === "CONDO" || t === "APARTMENT") return "condo";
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

export function zillowUrl(l: { url?: string; zpid?: string }): string {
  if (l.url) return /^https?:/.test(l.url) ? l.url : `https://www.zillow.com${l.url.startsWith("/") ? "" : "/"}${l.url}`;
  return l.zpid ? `https://www.zillow.com/homedetails/${l.zpid}_zpid/` : "https://www.zillow.com/";
}

export interface ScoredInput {
  listing: Listing;
  parcelCounty?: string;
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
  };
}

/** Insert or update. firstSeen is kept; lastSeen moves to now; a later stage is never replaced by an earlier one. */
export function upsert(map: SavedMap, rec: SavedListing): SavedListing {
  const prev = map[rec.key];
  const rank: Record<Stage, number> = { quick: 0, land: 1, full: 2 };
  const stage = prev && rank[prev.stage] > rank[rec.stage] ? prev.stage : rec.stage;
  const next = { ...rec, stage, firstSeen: prev?.firstSeen ?? rec.firstSeen };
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
  type: "all" | TypeKey;
  minPrice?: number;
  maxPrice?: number;
  showStale: boolean;
}

export const DEFAULT_FILTERS: Filters = { county: "all", type: "all", showStale: false };

export interface Ranked {
  rows: SavedListing[];
  total: number;
  stale: number;
  /** Records that match county/type/price but are hidden because they are stale. */
  hiddenStale: number;
}

/** Filter and rank: score desc, then gap desc, then most recently seen. */
export function rankSaved(map: SavedMap | SavedListing[], f: Filters, now: number): Ranked {
  const all = Array.isArray(map) ? map : Object.values(map);
  const matches = all.filter(
    (r) =>
      r.score >= 0 &&
      (f.county === "all" || r.county === f.county) &&
      (f.type === "all" || r.type === f.type) &&
      (f.minPrice == null || r.price >= f.minPrice) &&
      (f.maxPrice == null || r.price <= f.maxPrice),
  );
  const staleCount = matches.filter((r) => isStale(r, now)).length;
  const rows = matches
    .filter((r) => f.showStale || !isStale(r, now))
    .sort((a, b) => b.score - a.score || b.gap - a.gap || b.lastSeen - a.lastSeen);
  return { rows, total: all.length, stale: all.filter((r) => isStale(r, now)).length, hiddenStale: f.showStale ? 0 : staleCount };
}

export function ageLabel(rec: Pick<SavedListing, "lastSeen">, now: number): string {
  const d = Math.floor((now - rec.lastSeen) / DAY_MS);
  if (d <= 0) return "seen today";
  return d === 1 ? "seen yesterday" : `seen ${d} days ago`;
}
