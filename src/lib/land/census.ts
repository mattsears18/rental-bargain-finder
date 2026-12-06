import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";
import { hpiFactor, type HpiBundle } from "../fhfa";

export interface CensusResult {
  state: string;
  county: string;
  tract: string;
  blockGroup: string;
  zip?: string;
  acsMedian?: number;
  acsYear?: number;
  fhfaFactor?: number;
  fhfaSeries?: string;
}

let hpiPromise: Promise<HpiBundle> | undefined;
export async function loadHpi(): Promise<HpiBundle> {
  if (!hpiPromise) {
    const url =
      typeof chrome !== "undefined" && chrome.runtime?.getURL
        ? chrome.runtime.getURL("data/fhfa-hpi.json")
        : new URL("../../data/fhfa-hpi.json", import.meta.url).href;
    hpiPromise = fetch(url).then((r) => r.json());
  }
  return hpiPromise;
}

export async function getCensus(lat: number, lon: number): Promise<CensusResult | undefined> {
  const key = `census:${coordKey(lat, lon, 3)}`;
  const cached = await cacheGet<CensusResult>(key);
  if (cached) return cached;
  const params = new URLSearchParams({
    x: String(lon),
    y: String(lat),
    benchmark: "Public_AR_Current",
    vintage: "Current_Current",
    format: "json",
  });
  const res = await fetchThrottled(
    `https://geocoding.geo.census.gov/geocoder/geographies/coordinates?${params}`,
  );
  if (!res.ok) throw new Error(`Census geocoder HTTP ${res.status}`);
  const data = (await res.json()) as {
    result?: { geographies?: Record<string, { STATE?: string; COUNTY?: string; TRACT?: string; BLKGRP?: string; ZCTA5?: string }[]> };
  };
  const geo = data.result?.geographies ?? {};
  const tract = geo["Census Tracts"]?.[0];
  const block = geo["2020 Census Blocks"]?.[0] ?? geo["Census Blocks"]?.[0];
  const zcta = geo["ZIP Code Tabulation Areas"]?.[0] ?? geo["2020 ZIP Code Tabulation Areas"]?.[0];
  const state = tract?.STATE ?? block?.STATE;
  const county = tract?.COUNTY ?? block?.COUNTY;
  const tractId = tract?.TRACT ?? block?.TRACT;
  const bg = block?.BLKGRP;
  if (!state || !county || !tractId || !bg) return undefined;
  const zip = zcta?.ZCTA5;
  let acsMedian: number | undefined;
  let acsYear: number | undefined;
  // Prefer the newest 5-year ACS; fall back one vintage if needed.
  for (const year of [2024, 2023, 2022]) {
    try {
      const acsUrl =
        `https://api.census.gov/data/${year}/acs/acs5?get=B25077_001E&for=block%20group:${bg}` +
        `&in=state:${state}%20county:${county}%20tract:${tractId}`;
      const ar = await fetchThrottled(acsUrl);
      if (!ar.ok) continue;
      const table = (await ar.json()) as (string | number)[][];
      const val = Number(table?.[1]?.[0]);
      if (Number.isFinite(val) && val > 0) {
        acsMedian = val;
        acsYear = year;
        break;
      }
    } catch {
      // try older vintage
    }
  }
  let fhfa: { factor: number; series: string } | undefined;
  if (acsYear) {
    try {
      const bundle = await loadHpi();
      fhfa = hpiFactor(bundle, { zip, countyFips: state + county, fromYear: acsYear });
    } catch {
      fhfa = undefined;
    }
  }
  const result: CensusResult = {
    state,
    county,
    tract: tractId,
    blockGroup: bg,
    zip,
    acsMedian,
    acsYear,
    fhfaFactor: fhfa?.factor,
    fhfaSeries: fhfa?.series,
  };
  await cacheSet(key, result, TTL.census);
  return result;
}
