/** Copy and fraction for the side-panel loading indicator. Pure, so it can be unit-tested. */

export type ProgressStats = {
  total: number;
  scored: number;
  landDone: number;
  slopeDone: number;
};

export type ProgressCurrent = {
  score?: unknown;
  scoreError?: string;
  landState: "pending" | "running" | "done" | string;
  slopeState?: "pending" | "done" | string;
};

/**
 * A listing is "settled" once it has a score or a definite failure (no-data / error).
 * Land and slope still pending keep the indicator up after every listing is settled.
 */
export function progressMessage(opts: {
  stats?: ProgressStats;
  /** Listings with a score or a no-data/error badge. Defaults to stats.scored. */
  settled?: number;
  current?: ProgressCurrent;
}): string {
  const { stats, current } = opts;
  if (stats && stats.total > 1) {
    const settled = opts.settled ?? stats.scored;
    if (settled < stats.total) return `Scoring ${settled} of ${stats.total}…`;
    if (stats.landDone < stats.total) return `Checking land ${stats.landDone} of ${stats.total}…`;
    if (stats.slopeDone < stats.total) return `Checking slope ${stats.slopeDone} of ${stats.total}…`;
    return "";
  }
  if (current) {
    if (current.landState !== "done" && !current.score && !current.scoreError) return "Scoring this listing…";
    if (current.landState !== "done") return "Checking flood, soils and parcel…";
    if (current.slopeState === "pending") return "Checking slope…";
  }
  return "";
}

/** 0–1, weighting score, land, and slope equally so the bar keeps moving after badges appear. */
export function progressFraction(opts: { stats?: ProgressStats; settled?: number; current?: ProgressCurrent }): number {
  const { stats, current } = opts;
  if (stats && stats.total > 0) {
    const settled = Math.min(opts.settled ?? stats.scored, stats.total);
    return (settled + stats.landDone + stats.slopeDone) / (3 * stats.total);
  }
  if (current) {
    let n = 0;
    if (current.score || current.scoreError || current.landState === "done") n++;
    if (current.landState === "done") n++;
    if (current.slopeState === "done" || (current.landState === "done" && current.slopeState !== "pending")) n++;
    return n / 3;
  }
  return 0;
}
