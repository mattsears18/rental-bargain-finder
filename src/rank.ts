import type { Confidence } from "@engine/types";
import type { CountyName } from "./counties";
import type { StoredListing } from "./store";

export interface RankedRow {
  rank: number;
  score: number;
  confidence: Confidence;
  county: CountyName;
  address: string;
  city?: string;
  zip?: string;
  price: number;
  expected: number;
  /** (expected - price) / expected; positive = priced below expected. */
  gapPct: number;
  reason: string;
  badge: string;
  propertyType?: string;
  listingType?: string;
  beds?: number;
  baths?: number;
  sqft?: number;
  lotAcres?: number;
  yearBuilt?: number;
  daysOnMarket?: number;
  listedDate?: string;
  isNew: boolean;
  priceCutSinceLastRun?: { from: number; to: number; pct: number };
  priceCutsInListing: number;
  originalList?: number;
  mls?: string;
  link: string;
  floodZone?: string;
  slopePct?: number;
  septic?: string;
  roadFrontage?: boolean | null;
  compsCount: number;
  compsPrimary: string;
  baselineOnly: boolean;
  scoreDegraded: boolean;
  firstSeen: string;
  lastSeen: string;
  rentcastId: string;
  key: string;
}

const CONF_RANK: Record<Confidence, number> = { high: 2, medium: 1, low: 0 };

export function compareRows(a: Omit<RankedRow, "rank">, b: Omit<RankedRow, "rank">): number {
  return (
    b.score - a.score ||
    CONF_RANK[b.confidence] - CONF_RANK[a.confidence] ||
    b.gapPct - a.gapPct ||
    a.price - b.price ||
    a.key.localeCompare(b.key)
  );
}

export interface RowContext {
  /** Run id of the current run, and whether an earlier run exists (otherwise nothing is "new"). */
  runId: string;
  hadPriorRun: boolean;
  /** Price at the previous sighting, by key (taken BEFORE this run updated the history). */
  prevPrice: Map<string, number>;
}

export function toRow(s: StoredListing, ctx: RowContext): Omit<RankedRow, "rank"> | undefined {
  const sc = s.scored;
  if (!sc) return undefined;
  const prev = ctx.prevPrice.get(s.key);
  const price = s.listing.listPrice as number;
  const cut = prev != null && price < prev ? { from: prev, to: price, pct: (prev - price) / prev } : undefined;
  const parts = sc.score.parts.expected;
  const land = sc.land;
  return {
    score: sc.score.score,
    confidence: sc.score.confidence,
    county: s.county,
    address: s.listing.address ?? "",
    city: s.listing.city,
    zip: s.listing.zip,
    price,
    expected: Math.round(sc.score.expected),
    gapPct: sc.score.gap,
    reason: sc.score.reason,
    badge: sc.score.badge,
    propertyType: s.meta.propertyType,
    listingType: s.meta.listingType,
    beds: s.meta.bedrooms,
    baths: s.meta.bathrooms,
    sqft: s.listing.livingAreaSqft,
    lotAcres: s.listing.lotAcres != null ? Math.round(s.listing.lotAcres * 100) / 100 : undefined,
    yearBuilt: s.meta.yearBuilt,
    daysOnMarket: s.listing.daysOnMarket,
    listedDate: s.meta.listedDate,
    isNew: ctx.hadPriorRun && s.firstSeenRun === ctx.runId,
    priceCutSinceLastRun: cut,
    priceCutsInListing: s.listing.priceCuts?.length ?? 0,
    originalList: s.listing.originalList,
    mls: s.meta.mlsNumber ? `${s.meta.mlsName ?? "MLS"} #${s.meta.mlsNumber}` : undefined,
    link: s.meta.zillowUrl ?? s.listing.url ?? "",
    floodZone: land?.flood?.zone,
    slopePct: land?.slopePct != null ? Math.round(land.slopePct * 10) / 10 : undefined,
    septic: land?.soil?.septic,
    roadFrontage: land?.roadFrontage,
    compsCount: sc.compsCount,
    compsPrimary: sc.compsPrimary,
    baselineOnly: !parts.comps && !parts.zestimate,
    scoreDegraded: sc.degraded,
    firstSeen: s.firstSeen,
    lastSeen: s.lastSeen,
    rentcastId: s.meta.rentcastId,
    key: s.key,
  };
}

export function rankRows(rows: Omit<RankedRow, "rank">[]): RankedRow[] {
  return [...rows].sort(compareRows).map((r, i) => ({ ...r, rank: i + 1 }));
}
