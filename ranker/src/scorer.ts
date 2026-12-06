import { getFayetteComps } from "@engine/comps/fayette-pva";
import { FINAL_MAX_AGE_MS, inputSig, stripGeometry } from "@engine/final";
import { getLandCheck } from "@engine/land";
import { getSlope } from "@engine/land/usgs";
import { scoreListing } from "@engine/score";
import { buildScoreInput } from "@engine/score-input";
import type { BargainScore, Comp, LandCheck, Listing } from "@engine/types";
import type { CountyName } from "./counties";
import type { StoredScore } from "./store";

/** Same cut-off the extension uses: slope can only lower a score, so it is skipped below this (saves ~1 request per listing). */
export const SLOPE_MIN_SCORE = 40;

export interface EngineDeps {
  getLandCheck(lat: number, lon: number, opts: { withSlope: boolean }): Promise<LandCheck>;
  getSlope(lat: number, lon: number): Promise<{ pct: number; source?: string } | undefined>;
  /**
   * Comps for a location. The only inputs are the point, the county the point is in, and the property class:
   * nothing about other listings in the batch can reach this function.
   */
  getComps(q: { lat: number; lon: number; county: CountyName; propertyClass?: string }): Promise<{ comps: Comp[]; primary: string }>;
}

/**
 * The real engine. Comps: Fayette County PVA official sales within the engine's fixed radius, chosen by the county
 * POLYGON (the engine's own getComps uses a coarse box that misses the south and east edges of Fayette). Madison has no
 * official sales feed, so it scores from the ACS+FHFA area baseline only, exactly as the extension does.
 */
export const liveDeps: EngineDeps = {
  getLandCheck: (lat, lon, opts) => getLandCheck(lat, lon, opts),
  getSlope: (lat, lon) => getSlope(lat, lon),
  async getComps(q) {
    if (q.county === "fayette") {
      try {
        const comps = await getFayetteComps({ lat: q.lat, lon: q.lon, propertyClass: q.propertyClass });
        if (comps.length) return { comps, primary: "fayette-pva" };
      } catch {
        // fall through: no official comps available
      }
    }
    return { comps: [], primary: "none" };
  },
};

export interface ScoreOutcome {
  stored?: StoredScore;
  error?: string;
  reused: boolean;
}

function isScore(x: BargainScore | { error: string }): x is BargainScore {
  return !("error" in x);
}

export function canReuseScore(prior: StoredScore | undefined, listing: Listing, nowMs: number): prior is StoredScore {
  if (!prior || prior.degraded) return false;
  if (nowMs - prior.at >= FINAL_MAX_AGE_MS) return false;
  return prior.sig === inputSig(listing);
}

/** Score one listing: land checks (cached by the engine) -> comps -> score -> slope if promising -> final score. */
export async function scoreOne(
  listing: Listing,
  county: CountyName,
  deps: EngineDeps,
  prior: StoredScore | undefined,
  now = new Date(),
): Promise<ScoreOutcome> {
  if (canReuseScore(prior, listing, now.getTime())) return { stored: prior, reused: true };
  if (listing.lat == null || listing.lon == null) return { error: "no coordinates", reused: false };

  let land: LandCheck;
  try {
    land = await deps.getLandCheck(listing.lat, listing.lon, { withSlope: false });
  } catch (e) {
    land = { errors: [e instanceof Error ? e.message : String(e)], epaSites: [], unavailable: ["land checks"] };
  }
  const comps = await deps.getComps({ lat: listing.lat, lon: listing.lon, county, propertyClass: listing.propertyClass });

  const first = (() => {
    const input = buildScoreInput(listing, land, comps.comps);
    return input ? scoreListing(input, now) : ({ error: "No list price" } as const);
  })();
  if (!isScore(first)) return { error: first.error, reused: false };

  let slopeMeasured = false;
  let final = first;
  if (first.score >= SLOPE_MIN_SCORE) {
    const slope = await deps.getSlope(listing.lat, listing.lon).catch(() => undefined);
    if (slope) {
      land = { ...land, slopePct: slope.pct, slopeSource: slope.source };
      slopeMeasured = true;
    } else {
      land = { ...land, unavailable: [...(land.unavailable ?? []), "slope"] };
    }
    const input = buildScoreInput(listing, land, comps.comps);
    const again = input ? scoreListing(input, now) : first;
    if (isScore(again)) final = again;
  }

  const slopeNeeded = first.score >= SLOPE_MIN_SCORE;
  // Parcel / frontage are legitimately missing for some points, so they do not force a re-score; flood, soils and a needed slope do.
  const degraded = (land.unavailable ?? []).some((u) => u === "flood zone" || u === "soils" || u === "land checks" || (u === "slope" && slopeNeeded));
  return {
    reused: false,
    stored: {
      sig: inputSig(listing),
      at: now.getTime(),
      score: final,
      land: stripGeometry(land),
      compsCount: comps.comps.length,
      compsPrimary: comps.primary,
      slopeMeasured,
      degraded,
    },
  };
}

/** Bounded-concurrency map that keeps result order. */
export async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return out;
}
