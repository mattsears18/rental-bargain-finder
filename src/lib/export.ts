/**
 * Export / import of the saved dataset. Pure functions: the panel turns the output into a Blob download or reads a
 * chosen file, and the service worker (sole owner of the in-memory map) applies the merge.
 */
import {
  MAX_HISTORY,
  MAX_SAVED,
  mergeHistory,
  zillowUrl,
  type CountyKey,
  type PricePoint,
  type SavedListing,
  type SavedMap,
  type Stage,
  type TypeKey,
  TYPE_LABELS,
} from "./store";

export const EXPORT_FORMAT = "bargain-finder-export";
export const EXPORT_VERSION = 1;

export interface ExportFile {
  format: typeof EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  count: number;
  listings: SavedListing[];
}

const iso = (t?: number) => (t != null && Number.isFinite(t) ? new Date(t).toISOString() : "");

/** Newest-scored first, so a spreadsheet opens on the best listings. */
function ordered(rows: SavedListing[] | SavedMap): SavedListing[] {
  const all = Array.isArray(rows) ? rows : Object.values(rows);
  return [...all].sort((a, b) => b.score - a.score || b.gap - a.gap || b.lastSeen - a.lastSeen);
}

export function toJson(rows: SavedListing[] | SavedMap, now = Date.now()): string {
  const listings = ordered(rows);
  const file: ExportFile = { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: iso(now), count: listings.length, listings };
  return JSON.stringify(file, null, 1);
}

interface Column {
  name: string;
  get: (r: SavedListing) => string | number | boolean | undefined;
  /** Free text from Zillow or a parcel service: guarded against spreadsheet formula injection. */
  text?: boolean;
}

export const CSV_COLUMNS: Column[] = [
  { name: "zpid", get: (r) => r.zpid },
  { name: "address", get: (r) => r.address, text: true },
  { name: "county", get: (r) => r.county },
  { name: "type", get: (r) => TYPE_LABELS[r.type] ?? r.type },
  { name: "status", get: (r) => r.status ?? "FOR_SALE" },
  { name: "list_price", get: (r) => r.price },
  { name: "expected_price", get: (r) => r.expected },
  { name: "gap_pct", get: (r) => Math.round(r.gap * 1000) / 10 },
  { name: "score", get: (r) => r.score },
  { name: "confidence", get: (r) => r.confidence },
  { name: "final", get: (r) => r.final },
  { name: "reason", get: (r) => r.reason, text: true },
  { name: "city", get: (r) => r.city, text: true },
  { name: "zip", get: (r) => r.zip },
  { name: "home_type", get: (r) => r.homeType },
  { name: "beds", get: (r) => r.beds },
  { name: "baths", get: (r) => r.baths },
  { name: "invest_score", get: (r) => r.investScore },
  { name: "est_rent", get: (r) => r.rent },
  { name: "rent_source", get: (r) => r.rentSource, text: true },
  { name: "rent_to_price", get: (r) => r.ratioPct ?? (r.rentRatio != null ? (r.rentRatio * 100).toFixed(2) + "%" : undefined) },
  { name: "one_pct_rule", get: (r) => r.onePct },
  { name: "gross_yield", get: (r) => r.grossYield },
  { name: "cash_flow_monthly", get: (r) => r.cashFlow },
  { name: "units", get: (r) => r.units },
  { name: "zestimate", get: (r) => r.zestimate },
  { name: "sqft", get: (r) => r.sqft },
  { name: "acres", get: (r) => r.acres },
  { name: "days_on_market", get: (r) => r.dom },
  { name: "flood_zone", get: (r) => r.floodZone },
  { name: "in_flood_hazard_area", get: (r) => r.sfha },
  { name: "floodway", get: (r) => r.floodway },
  { name: "slope_pct", get: (r) => r.slopePct },
  { name: "soil", get: (r) => r.soil, text: true },
  { name: "septic_rating", get: (r) => r.septic },
  { name: "epa_sites_nearby", get: (r) => r.epaCount },
  { name: "epa_nearest_mi", get: (r) => r.epaNearestMi },
  { name: "epa_nearest_name", get: (r) => r.epaNearest, text: true },
  { name: "road_frontage", get: (r) => r.frontage },
  { name: "parcel_id", get: (r) => r.parcelId, text: true },
  { name: "lat", get: (r) => r.lat },
  { name: "lon", get: (r) => r.lon },
  { name: "zillow_url", get: (r) => r.url },
  { name: "first_seen", get: (r) => iso(r.firstSeen) },
  { name: "last_seen", get: (r) => iso(r.lastSeen) },
  { name: "price_history", get: (r) => (r.priceHistory ?? []).map((p) => `${iso(p.t).slice(0, 10)}:${p.price}`).join(" | ") },
];

export function csvCell(v: string | number | boolean | undefined, text = false): string {
  if (v === undefined || v === null) return "";
  let s = typeof v === "string" ? v : String(v);
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: SavedListing[] | SavedMap): string {
  const lines = [CSV_COLUMNS.map((c) => c.name).join(",")];
  for (const r of ordered(rows)) lines.push(CSV_COLUMNS.map((c) => csvCell(c.get(r), c.text)).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`; // BOM so Excel reads UTF-8
}

// ---------- import ----------

const COUNTIES: CountyKey[] = ["fayette", "madison"];
const CONFIDENCE = ["high", "medium", "low"] as const;
const STAGES: Stage[] = ["quick", "land", "full"];
const ZILLOW = /^https:\/\/(www\.)?zillow\.com\//i;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, max = 400): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

/** Validate one record from a file. Anything malformed is dropped rather than repaired, and URLs are forced to Zillow. */
export function sanitize(raw: unknown): SavedListing | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const key = str(r.key, 200);
  const price = num(r.price);
  const score = num(r.score);
  if (!key || !price || price <= 0 || score == null || score < 0) return undefined;
  if (!COUNTIES.includes(r.county as CountyKey)) return undefined;
  const type = typeof r.type === "string" && r.type in TYPE_LABELS ? (r.type as TypeKey) : "other";
  const confidence = CONFIDENCE.includes(r.confidence as never) ? (r.confidence as SavedListing["confidence"]) : "low";
  const stage = STAGES.includes(r.stage as Stage) ? (r.stage as Stage) : "quick";
  const zpid = str(r.zpid, 30);
  const urlIn = str(r.url, 500);
  const history: PricePoint[] = Array.isArray(r.priceHistory)
    ? r.priceHistory
        .map((p) => ({ t: num((p as PricePoint)?.t) ?? NaN, price: num((p as PricePoint)?.price) ?? NaN }))
        .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.price))
        .slice(0, MAX_HISTORY * 2)
    : [];
  const firstSeen = num(r.firstSeen) ?? Date.now();
  const lastSeen = num(r.lastSeen) ?? firstSeen;
  return {
    key,
    zpid,
    address: str(r.address),
    county: r.county as CountyKey,
    type,
    price: Math.round(price),
    expected: Math.round(num(r.expected) ?? price),
    gap: num(r.gap) ?? 0,
    score,
    confidence,
    reason: str(r.reason, 200) ?? "",
    lat: num(r.lat),
    lon: num(r.lon),
    url: urlIn && ZILLOW.test(urlIn) ? urlIn : zillowUrl({ zpid }),
    status: str(r.status, 40),
    stage,
    final: bool(r.final) ?? false,
    firstSeen: Math.min(firstSeen, lastSeen),
    lastSeen,
    city: str(r.city, 80),
    zip: str(r.zip, 10),
    homeType: str(r.homeType, 30),
    beds: num(r.beds),
    baths: num(r.baths),
    investScore: num(r.investScore),
    rent: num(r.rent),
    rentSource: str(r.rentSource, 40),
    rentRatio: num(r.rentRatio),
    ratioPct: str(r.ratioPct, 12),
    onePct: r.onePct === "pass" || r.onePct === "near" || r.onePct === "fail" ? r.onePct : undefined,
    grossYield: num(r.grossYield),
    cashFlow: num(r.cashFlow),
    units: num(r.units),
    zestimate: num(r.zestimate),
    sqft: num(r.sqft),
    acres: num(r.acres),
    dom: num(r.dom),
    floodZone: str(r.floodZone, 20),
    sfha: bool(r.sfha),
    floodway: bool(r.floodway),
    slopePct: num(r.slopePct),
    soil: str(r.soil, 120),
    septic: str(r.septic, 30),
    epaCount: num(r.epaCount),
    epaNearestMi: num(r.epaNearestMi),
    epaNearest: str(r.epaNearest, 120),
    frontage: bool(r.frontage),
    parcelId: str(r.parcelId, 60),
    priceHistory: history.length ? mergeHistory(history) : [{ t: lastSeen, price: Math.round(price) }],
  };
}

export interface ParsedImport {
  records: SavedListing[];
  /** Records in the file that were malformed and dropped. */
  rejected: number;
}

/** Accepts the export envelope or a bare array of records. Throws a plain-English Error for anything else. */
export function parseImport(text: string): ParsedImport {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("That file is not valid JSON. Import the .json file exported from Bargain Finder (CSV cannot be imported).");
  }
  const list = Array.isArray(data) ? data : (data as ExportFile | undefined)?.listings;
  if (!Array.isArray(list)) throw new Error("No listings found in that file. Use a .json file exported from Bargain Finder.");
  const records: SavedListing[] = [];
  let rejected = 0;
  for (const raw of list) {
    const rec = sanitize(raw);
    if (rec) records.push(rec);
    else rejected++;
  }
  return { records, rejected };
}

export interface MergeResult {
  added: number;
  updated: number;
  unchanged: number;
  /** Records dropped because the dataset is at its size limit. */
  trimmed: number;
}

/**
 * Merge records into the map. Same key: the record seen more recently supplies the score fields, firstSeen is the
 * earliest of the two, price history is the union, and detail fields the winner lacks are filled from the other.
 * Importing the same file twice changes nothing.
 */
export function mergeInto(map: SavedMap, incoming: SavedListing[], max = MAX_SAVED): MergeResult {
  const res: MergeResult = { added: 0, updated: 0, unchanged: 0, trimmed: 0 };
  for (const inc of incoming) {
    const cur = map[inc.key];
    if (!cur) {
      map[inc.key] = inc;
      res.added++;
      continue;
    }
    const [win, lose] = inc.lastSeen > cur.lastSeen ? [inc, cur] : [cur, inc];
    const merged = { ...win } as SavedListing;
    const bag = merged as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(lose)) if (bag[k] === undefined && v !== undefined) bag[k] = v;
    merged.firstSeen = Math.min(cur.firstSeen, inc.firstSeen);
    merged.lastSeen = Math.max(cur.lastSeen, inc.lastSeen);
    merged.priceHistory = mergeHistory(cur.priceHistory, inc.priceHistory);
    if (JSON.stringify(merged) === JSON.stringify(cur)) {
      res.unchanged++;
    } else {
      map[inc.key] = merged;
      res.updated++;
    }
  }
  const all = Object.values(map);
  if (all.length > max) {
    all.sort((a, b) => b.lastSeen - a.lastSeen || b.score - a.score);
    for (const r of all.slice(max)) delete map[r.key];
    res.trimmed = all.length - max;
  }
  return res;
}
