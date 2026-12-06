/**
 * Who still needs a land or slope check, and how the side-panel status line is worded.
 *
 * Pure functions so the "queue never finishes" cases can be unit-tested without a service worker:
 * a listing whose quick score is already on the badge is still work; work includes listings that are
 * only in the saved/Top scored set (no longer on the Zillow page); a "running" check that cannot
 * have survived a service-worker restart is treated as pending again.
 */
import { listingFromSaved, type SavedListing } from "./store";
import type { Listing } from "./types";

export type LandState = "pending" | "running" | "done";
export type SlopeState = "pending" | "done";

export interface WorkAnalysis {
  landState: LandState;
  slopeState?: SlopeState;
  score?: number;
}

export type WorkKind = "land" | "slope" | "none";

/** After a service-worker restart there is no in-flight request: "running" is a leftover and must be retried. */
export function recoverLandState(state: LandState, workersAlive: number): LandState {
  return state === "running" && workersAlive === 0 ? "pending" : state;
}

/**
 * What still has to run for this listing.
 * - saved.final / a finished analysis → nothing
 * - land not done (including a leftover "running") → land
 * - land done, slope still pending → slope
 * - no analysis yet, saved stage "land" → slope; otherwise land
 */
export function workKind(
  rec: { final?: boolean; stage?: "quick" | "land" | "full"; score?: number } | undefined,
  a: WorkAnalysis | undefined,
): WorkKind {
  if (a) {
    if (a.landState !== "done") return "land";
    if (a.slopeState === "pending") return "slope";
    return "none";
  }
  if (rec?.final) return "none";
  if (rec?.stage === "full") return "none";
  if (rec?.stage === "land") return "slope";
  return "land";
}

export interface WorkInput {
  page: Listing[];
  currentKey?: string;
  saved: SavedListing[];
  /** Listings remembered from an earlier queue so off-page work can resume after a restart. */
  remembered?: Listing[];
  analysis: (key: string) => WorkAnalysis | undefined;
  scoreOf: (key: string) => number | undefined;
}

export interface WorkPlan {
  landQueue: string[];
  slopeQueue: string[];
  listings: Listing[];
}

function uniqueListings(groups: Listing[][]): Listing[] {
  const seen = new Set<string>();
  const out: Listing[] = [];
  for (const g of groups) {
    for (const l of g) {
      if (!l?.key || seen.has(l.key)) continue;
      seen.add(l.key);
      out.push(l);
    }
  }
  return out;
}

/**
 * Build land and slope queues. Current listing first, then on-page listings with no badge yet, then
 * on-page by phase-1 score, then off-page (Top scored / saved) by score. Off-page provisionals are
 * never dropped just because they left the current Zillow view.
 */
export function planWork(input: WorkInput): WorkPlan {
  const pageKeys = new Set(input.page.map((l) => l.key));
  const listings = uniqueListings([
    input.currentKey ? input.page.filter((l) => l.key === input.currentKey) : [],
    input.page,
    input.remembered ?? [],
    input.saved.filter((s) => !s.final).map(listingFromSaved),
  ]);

  const kind = new Map<string, WorkKind>();
  for (const l of listings) {
    const rec = input.saved.find((s) => s.key === l.key);
    kind.set(l.key, workKind(rec, input.analysis(l.key)));
  }

  const land = listings.filter((l) => kind.get(l.key) === "land").map((l) => l.key);
  const slope = listings.filter((l) => kind.get(l.key) === "slope").map((l) => l.key);

  const hasBadge = (k: string) => (input.scoreOf(k) ?? -1) >= 0;
  const byScore = (a: string, b: string) => (input.scoreOf(b) ?? -1) - (input.scoreOf(a) ?? -1);
  const onPage = (k: string) => pageKeys.has(k);
  const order = (keys: string[]): string[] => [
    ...keys.filter((k) => k === input.currentKey),
    ...keys.filter((k) => k !== input.currentKey && onPage(k) && !hasBadge(k)),
    ...keys.filter((k) => k !== input.currentKey && onPage(k) && hasBadge(k)).sort(byScore),
    ...keys.filter((k) => k !== input.currentKey && !onPage(k)).sort(byScore),
  ];

  return { landQueue: order(land), slopeQueue: order(slope), listings };
}

export interface ViewStats {
  total: number;
  scored: number;
  final: number;
  quick: number;
  unscored: number;
}

export function viewStats(rows: { score?: number; final?: boolean }[]): ViewStats {
  let scored = 0, fin = 0, quick = 0;
  for (const r of rows) {
    if ((r.score ?? -1) < 0) continue;
    scored++;
    if (r.final === false) quick++;
    else fin++;
  }
  return { total: rows.length, scored, final: fin, quick, unscored: rows.length - scored };
}

/** "478 listings · 311 scored: 94 final, 217 quick · 167 can't be scored (no price/value)" */
export function formatViewStatus(s: ViewStats): string {
  if (s.total <= 0) return "";
  const scoredBit = s.scored
    ? `${s.scored} scored: ${s.final} final, ${s.quick} quick`
    : "0 scored";
  const none = s.unscored ? ` · ${s.unscored} can't be scored (no price/value)` : "";
  return `${s.total} listings · ${scoredBit}${none}`;
}

/** Re-publish a snapshot while any badge is still waiting OR still a Quick score (not only "Scoring…"). */
export function shouldRepublish(opts: {
  sig: string;
  lastSig: string;
  pending: boolean;
  provisional: boolean;
  now: number;
  lastPublish: number;
  intervalMs?: number;
}): boolean {
  if (opts.sig !== opts.lastSig) return true;
  if (!opts.pending && !opts.provisional) return false;
  return opts.now - opts.lastPublish > (opts.intervalMs ?? 15_000);
}
