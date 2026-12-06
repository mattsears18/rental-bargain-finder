import type { LandCheck } from "../types";
import { getCensus } from "./census";
import { getEpaSites } from "./epa";
import { getFlood } from "./fema";
import { getRoadFrontage } from "./frontage";
import { getParcel } from "./parcels";
import { getSoil } from "./usda";
import { getSlopePct } from "./usgs";

export async function getLandCheck(lat: number, lon: number): Promise<LandCheck> {
  const errors: string[] = [];
  const settled = await Promise.allSettled([
    getFlood(lat, lon),
    getSoil(lat, lon),
    getSlopePct(lat, lon),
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
  const slopePct = val<number | undefined>(2);
  const epaSites = val<(Awaited<ReturnType<typeof getEpaSites>>)>(3) ?? [];
  const parcel = val<(Awaited<ReturnType<typeof getParcel>>)>(4);
  const census = val<(Awaited<ReturnType<typeof getCensus>>)>(5);
  let roadFrontage: boolean | null = null;
  try {
    roadFrontage = await getRoadFrontage(lat, lon, parcel);
  } catch (e) {
    errors.push(`frontage: ${e instanceof Error ? e.message : String(e)}`);
  }
  return {
    flood,
    soil,
    slopePct,
    epaSites,
    roadFrontage,
    parcel,
    acsMedian: census?.acsMedian,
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
