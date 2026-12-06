import fs from "node:fs";
import path from "node:path";
import type { BargainScore, LandCheck, Listing } from "@engine/types";
import type { ListingMeta } from "./normalize";
import type { CountyName } from "./counties";

export interface StoredScore {
  /** inputSig() of the listing when scored: price | status | days-on-market bucket. */
  sig: string;
  at: number;
  score: BargainScore;
  land?: LandCheck;
  compsCount: number;
  compsPrimary: string;
  slopeMeasured: boolean;
  /** True when a land service was down: the score is kept for display but re-scored next run. */
  degraded: boolean;
}

export interface StoredListing {
  key: string;
  county: CountyName;
  firstSeen: string;
  firstSeenRun: string;
  lastSeen: string;
  lastSeenRun: string;
  active: boolean;
  delistedOn?: string;
  /** One point per run where the price differed from the previous point (plus the first sighting). */
  priceHistory: { date: string; price: number }[];
  listing: Listing;
  meta: ListingMeta;
  scored?: StoredScore;
}

export interface RunRecord {
  id: string;
  at: string;
  mode: "full" | "new" | "fixtures-full" | "fixtures-new";
  complete: boolean;
  requests: number;
  listingsSeen: number;
}

export interface State {
  version: 1;
  runs: RunRecord[];
  listings: Record<string, StoredListing>;
}

export const emptyState = (): State => ({ version: 1, runs: [], listings: {} });

export function loadState(file: string): State {
  if (!fs.existsSync(file)) return emptyState();
  return JSON.parse(fs.readFileSync(file, "utf8")) as State;
}

export function saveState(file: string, state: State): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}
