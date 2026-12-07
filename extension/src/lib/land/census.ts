import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";

export interface CensusResult {
  /** B25064 ACS median gross rent (monthly) for the block group; a fallback when the page has no Zillow rent. */
  acsRent?: number;
  acsYear?: number;
}

let censusKeyBlockedUntil = 0;
/** True while the keyless census API has told us we are over its daily limit. */
export const censusBlocked = () => Date.now() < censusKeyBlockedUntil;

/** api.census.gov without a key allows ~500 requests/IP/day, then redirects to "missing key": back off for an hour. */
async function acsRentFromCensusApi(state: string, county: string, tract: string, bg: string) {
  if (Date.now() < censusKeyBlockedUntil) return undefined;
  for (const year of [2024, 2023]) {
    const url =
      `https://api.census.gov/data/${year}/acs/acs5?get=B25064_001E&for=block%20group:${bg}` +
      `&in=state:${state}%20county:${county}%20tract:${tract}`;
    const res = await fetchThrottled(url, { redirect: "manual" });
    if (res.type === "opaqueredirect" || res.status === 0 || res.status === 302 || !(res.headers.get("content-type") ?? "").includes("json")) {
      censusKeyBlockedUntil = Date.now() + 60 * 60 * 1000;
      return undefined;
    }
    if (!res.ok) continue;
    const table = (await res.json()) as (string | number)[][];
    const rent = Number(table?.[1]?.[0]);
    if (Number.isFinite(rent) && rent > 0) return { acsRent: rent, acsYear: year };
  }
  return undefined;
}

export async function getCensus(lat: number, lon: number): Promise<CensusResult | undefined> {
  const key = `acsrent:${coordKey(lat, lon, 3)}`;
  const cached = await cacheGet<CensusResult>(key);
  if (cached) return cached;
  const params = new URLSearchParams({ x: String(lon), y: String(lat), benchmark: "Public_AR_Current", vintage: "Current_Current", format: "json" });
  const res = await fetchThrottled(`https://geocoding.geo.census.gov/geocoder/geographies/coordinates?${params}`);
  if (!res.ok) throw new Error(`Census geocoder HTTP ${res.status}`);
  const data = (await res.json()) as { result?: { geographies?: Record<string, { STATE?: string; COUNTY?: string; TRACT?: string; BLKGRP?: string }[]> } };
  const geo = data.result?.geographies ?? {};
  const tract = geo["Census Tracts"]?.[0];
  const block = geo["2020 Census Blocks"]?.[0] ?? geo["Census Blocks"]?.[0];
  const state = tract?.STATE ?? block?.STATE;
  const county = tract?.COUNTY ?? block?.COUNTY;
  const tractId = tract?.TRACT ?? block?.TRACT;
  const bg = block?.BLKGRP;
  if (!state || !county || !tractId || !bg) return undefined;
  const result: CensusResult = (await acsRentFromCensusApi(state, county, tractId, bg).catch(() => undefined)) ?? {};
  if (result.acsRent || !censusBlocked()) await cacheSet(key, result, TTL.census);
  return result;
}
