/**
 * How a score is written when it is only the quick (price-and-value) estimate versus the finished score.
 * Shared by the Zillow-page badges, the side panel, the Top scored list and the map.
 */
export const QUICK_TOOLTIP =
  "Quick score: price and expected value only. It will change after flood, soil, parcel and slope checks, and can change when you open the listing. This is not a final score.";

/** True only when the score is still the quick/land pass (hit.final === false). Missing final is treated as finished. */
export function isProvisional(hit?: { final?: boolean } | null): boolean {
  return hit?.final === false;
}

/** Number in the pill or ring: "70" when finished, "~100" when quick. */
export function shortScoreLabel(score: number, final = true): string {
  if (score < 0) return "—";
  return final ? String(score) : `~${score}`;
}

/**
 * Text on a Zillow card badge or a map popup.
 * Quick: "~100 Quick" (the "Quick" word is in the text, not only in a style, so it cannot be missed).
 * Finished: the scorer's badge, e.g. "70 · 5% under comps".
 */
export function displayBadge(hit: { badge: string; score: number; final?: boolean }): string {
  if (hit.score < 0) return hit.badge || "No score · not enough data";
  if (hit.final !== false) return hit.badge;
  return `~${hit.score} Quick`;
}

/** Finals first, then score, then gap, then most recently seen — a quick 100 is not ranked as if it were a finished 100. */
export function compareScores<T extends { score: number; final?: boolean; gap?: number; lastSeen?: number }>(a: T, b: T): number {
  return Number(b.final !== false) - Number(a.final !== false) || b.score - a.score || (b.gap ?? 0) - (a.gap ?? 0) || (b.lastSeen ?? 0) - (a.lastSeen ?? 0);
}
