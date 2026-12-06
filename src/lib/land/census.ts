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
  /** B25064 median gross rent (monthly), when the ACS call returns it. */
  acsRent?: number;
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


const ESRI_ACS =
  "https://services.arcgis.com/P3ePLMYs2RVChkJx/arcgis/rest/services/ACS_Housing_Occupancy_and_Tenure_Unit_Value_Boundaries/FeatureServer";
let censusKeyBlockedUntil = 0;

/** api.census.gov without a key: block-group median home value. It allows ~500 requests/IP/day, then redirects to "missing key". */
async function acsFromCensusApi(state: string, county: string, tract: string, bg: string) {
  if (Date.now() < censusKeyBlockedUntil) return undefined;
  for (const year of [2024, 2023]) {
    const url =
      `https://api.census.gov/data/${year}/acs/acs5?get=B25077_001E,B25064_001E&for=block%20group:${bg}` +
      `&in=state:${state}%20county:${county}%20tract:${tract}`;
    const res = await fetchThrottled(url, { redirect: "manual" });
    if (res.type === "opaqueredirect" || res.status === 0 || res.status === 302 || !(res.headers.get("content-type") ?? "").includes("json")) {
      censusKeyBlockedUntil = Date.now() + 60 * 60 * 1000;
      return undefined;
    }
    if (!res.ok) continue;
    const table = (await res.json()) as (string | number)[][];
    const val = Number(table?.[1]?.[0]);
    const rent = Number(table?.[1]?.[1]);
    if (Number.isFinite(val) && val > 0)
      return { value: val, year, rent: Number.isFinite(rent) && rent > 0 ? rent : undefined };
  }
  return undefined;
}

/** Esri Living Atlas copy of ACS 5-year B25077 (median home value), keyless. Tract level, latest release (2020-2024). */
async function acsFromEsri(state: string, county: string, tract: string) {
  const geoid = `${state}${county}${tract}`;
  for (const [layer, id] of [[2, geoid], [1, `${state}${county}`]] as const) {
    const params = new URLSearchParams({ where: `GEOID='${id}'`, outFields: "B25077_001E", returnGeometry: "false", f: "json" });
    const res = await fetchThrottled(`${ESRI_ACS}/${layer}/query?${params}`, undefined, 300, 15_000);
    if (!res.ok) continue;
    const data = (await res.json()) as { features?: { attributes: { B25077_001E?: number } }[] };
    const val = Number(data.features?.[0]?.attributes?.B25077_001E);
    if (Number.isFinite(val) && val > 0) return { value: val, year: 2024 };
  }
  return undefined;
}

async function getAcsMedian(state: string, county: string, tract: string, bg: string): Promise<{ value: number; year: number; rent?: number } | undefined> {
  const key = `acs3:${state}${county}${tract}${bg}`;
  const cached = await cacheGet<{ value: number; year: number }>(key);
  if (cached) return cached;
  let out: { value: number; year: number } | undefined;
  try {
    out = await acsFromCensusApi(state, county, tract, bg);
  } catch {
    out = undefined;
  }
  if (!out) {
    try {
      out = await acsFromEsri(state, county, tract);
    } catch {
      out = undefined;
    }
  }
  if (out) await cacheSet(key, out, TTL.census);
  return out;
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
  const acs = await getAcsMedian(state, county, tractId, bg);
  const acsMedian = acs?.value;
  const acsRent = acs?.rent;
  const acsYear = acs?.year;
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
    acsRent,
    acsYear,
    fhfaFactor: fhfa?.factor,
    fhfaSeries: fhfa?.series,
  };
  await cacheSet(key, result, TTL.census);
  return result;
}
