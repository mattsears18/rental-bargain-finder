import type { LandCheck } from "../types";
import { getCensus } from "./census";
import { getEpaSites } from "./epa";
import { getFlood } from "./fema";
import { frontageForScore, getFrontage } from "./frontage";
import { getParcel } from "./parcels";
import { getSoil } from "./usda";
import { getSlope, getSlopePct } from "./usgs";

/**
 * Land checks. Slope is the slow, flaky one (public DEM services), so the service worker passes withSlope:false,
 * scores with everything else, and fetches slope afterwards at lower priority.
 */
export async function getLandCheck(lat: number, lon: number, opts: { withSlope?: boolean } = {}): Promise<LandCheck> {
  const withSlope = opts.withSlope ?? true;
  const errors: string[] = [];
  const settled = await Promise.allSettled([
    getFlood(lat, lon),
    getSoil(lat, lon),
    withSlope ? getSlope(lat, lon) : Promise.resolve(undefined),
    getEpaSites(lat, lon),
    getParcel(lat, lon),
    getCensus(lat, lon),
  ]);
  const names = ["flood", "soil", "slope", "epa", "parcel", "census"] as const;
  const val = <T>(i: number): T | undefined => {
    const s = settled[i];
    if (s.status === "fulfilled") return s.value as T;
    errors.push(`${names[i]}: ${s.reason instanceof Error ? s.reason.message : String(s.reason)}`);
    return undefined;
  };
  const flood = val<(Awaited<ReturnType<typeof getFlood>>)>(0);
  const soil = val<(Awaited<ReturnType<typeof getSoil>>)>(1);
  const slope = val<Awaited<ReturnType<typeof getSlope>>>(2);
  const epaSites = val<(Awaited<ReturnType<typeof getEpaSites>>)>(3) ?? [];
  const parcel = val<(Awaited<ReturnType<typeof getParcel>>)>(4);
  const census = val<(Awaited<ReturnType<typeof getCensus>>)>(5);
  const frontage = await getFrontage(lat, lon, parcel).catch(() => undefined);
  const unavailable: string[] = [];
  if (!flood) unavailable.push("flood zone");
  if (!soil) unavailable.push("soils");
  if (withSlope && !slope) unavailable.push("slope");
  if (!parcel) unavailable.push("parcel");
  if (!frontage) unavailable.push("road frontage");
  return {
    flood,
    soil,
    slopePct: slope?.pct,
    slopeSource: slope?.source,
    epaSites,
    roadFrontage: frontageForScore(frontage),
    roadName: frontage?.road,
    unavailable,
    parcel,
    acsMedian: census?.acsMedian,
    acsRent: census?.acsRent,
    acsYear: census?.acsYear,
    census: census
      ? {
          state: census.state,
          county: census.county,
          tract: census.tract,
          blockGroup: census.blockGroup,
          zip: census.zip,
        }
      : undefined,
    fhfaFactor: census?.fhfaFactor,
    errors,
  };
}

export { getFlood, getSoil, getSlopePct, getEpaSites, getParcel, getCensus };
