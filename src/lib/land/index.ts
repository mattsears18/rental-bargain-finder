import type { LandCheck } from "../types";
import { getCensus } from "./census";
import { getEpaSites } from "./epa";
import { getFlood } from "./fema";
import { getSlope } from "./usgs";

/**
 * Flood zone, slope, EPA sites and ACS rent for ONE property (the one open on Zillow). Slope is the slow, flaky one (public DEM services), so the
 * service worker passes withSlope:false first, shows everything else, and fetches slope afterwards.
 */
export async function getLandCheck(lat: number, lon: number, opts: { withSlope?: boolean } = {}): Promise<LandCheck> {
  const withSlope = opts.withSlope ?? true;
  const errors: string[] = [];
  const settled = await Promise.allSettled([
    getFlood(lat, lon),
    withSlope ? getSlope(lat, lon) : Promise.resolve(undefined),
    getEpaSites(lat, lon),
    getCensus(lat, lon),
  ]);
  const names = ["flood", "slope", "epa", "census"] as const;
  const val = <T>(i: number): T | undefined => {
    const s = settled[i];
    if (s.status === "fulfilled") return s.value as T;
    errors.push(`${names[i]}: ${s.reason instanceof Error ? s.reason.message : String(s.reason)}`);
    return undefined;
  };
  const flood = val<Awaited<ReturnType<typeof getFlood>>>(0);
  const slope = val<Awaited<ReturnType<typeof getSlope>>>(1);
  const epa = val<Awaited<ReturnType<typeof getEpaSites>>>(2);
  const census = val<Awaited<ReturnType<typeof getCensus>>>(3);
  const unavailable: string[] = [];
  if (!flood) unavailable.push("flood zone");
  if (withSlope && !slope) unavailable.push("slope");
  if (!epa) unavailable.push("EPA sites");
  return {
    flood,
    slopePct: slope?.pct,
    slopeSource: slope?.source,
    epaSites: epa ?? [],
    unavailable,
    acsRent: census?.acsRent,
    acsYear: census?.acsYear,
    errors,
  };
}

export { getFlood, getEpaSites, getCensus };
