import type { BargainScore, LandCheck, Listing } from "./types";

/** A finished score is reused for this long before the listing is checked again (matches the land-data cache TTL). */
export const FINAL_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Buckets line up with the days-on-market bonuses in score.ts (1.5× and 2× the area median of 35 days = 53 and 71 days),
 * so a listing is only re-scored when its days-on-market could actually change the score.
 */
export function domBucket(days?: number): string {
  if (days == null) return "?";
  if (days < 14) return "0";
  if (days < 30) return "1";
  if (days < 53) return "2";
  if (days < 71) return "3";
  return "4";
}

/** The listing inputs that, when they change, mean the score must be recomputed: price, status, days-on-market bucket. */
export function inputSig(l: Pick<Listing, "listPrice" | "status" | "daysOnMarket">): string {
  return `${Math.round(l.listPrice ?? 0)}|${(l.status ?? "FOR_SALE").toUpperCase()}|${domBucket(l.daysOnMarket)}`;
}

/** 1 when the listing carries a description (a detail page), which the score reads for keywords. */
export function richness(l: Pick<Listing, "description">): 0 | 1 {
  return l.description ? 1 : 0;
}

export interface FinalRecord {
  sig: string;
  at: number;
  rich: 0 | 1;
  /** Whether slope was actually measured (it is skipped for listings below the cut-off). */
  slope: boolean;
  score: BargainScore;
  /** Land check without parcel geometry (not needed after the frontage check). */
  land?: LandCheck;
  compsCount: number;
  compsPrimary?: string;
}

/** A stored final score can stand in for a fresh one while the inputs are unchanged and it is under a week old. */
export function canReuse(f: FinalRecord | undefined, l: Listing, now: number): f is FinalRecord {
  if (!f) return false;
  if (now - f.at >= FINAL_MAX_AGE_MS) return false;
  if (f.sig !== inputSig(l)) return false;
  // A detail page adds a description the score reads; a search card never removes one.
  if (richness(l) > f.rich) return false;
  return true;
}

export function stripGeometry(land?: LandCheck): LandCheck | undefined {
  if (!land) return land;
  if (!land.parcel?.geometry) return land;
  const { geometry: _g, ...parcel } = land.parcel;
  return { ...land, parcel };
}
