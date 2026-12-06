import { destPoint } from "../geo";
import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";

const STEP_M = 30;
const FT_PER_M = 3.28084;

export interface SlopeResult {
  pct: number;
  source: "USGS 3DEP 1 m" | "Open-Meteo 90 m";
}

let dem3dpFails = 0;
let dem3dpDownUntil = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Center, then N, E, S, W at `stepM` metres. */
function crossPoints(lat: number, lon: number, stepM: number) {
  return [
    { lat, lon },
    destPoint(lat, lon, 0, stepM), // north
    destPoint(lat, lon, stepM, 0), // east
    destPoint(lat, lon, 0, -stepM), // south
    destPoint(lat, lon, -stepM, 0), // west
  ];
}

/** Average slope % from a 5-point cross (central differences, N-S and E-W). Elevations in metres. */
export function slopeFromCross(z: number[], stepM: number): number {
  const [, n, e, s, w] = z;
  const dzdx = (e - w) / (2 * stepM);
  const dzdy = (n - s) / (2 * stepM);
  return Math.sqrt(dzdx * dzdx + dzdy * dzdy) * 100;
}

async function retry<T>(label: string, fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (e) {
      lastErr = e;
      if (i < attempts - 1) await sleep(800 * 2 ** i);
    }
  }
  throw new Error(`${label}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

/** USGS 3DEP ImageServer getSamples: one request for all five points (EPQS was timing out). */
async function sample3dep(points: { lat: number; lon: number }[]): Promise<number[]> {
  const params = new URLSearchParams({
    geometry: JSON.stringify({ points: points.map((p) => [p.lon, p.lat]), spatialReference: { wkid: 4326 } }),
    geometryType: "esriGeometryMultipoint",
    returnFirstValueOnly: "true",
    interpolation: "RSP_BilinearInterpolation",
    f: "json",
  });
  const res = await fetchThrottled(
    `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/getSamples?${params}`,
    undefined,
    400,
    8_000,
  );
  if (!res.ok) throw new Error(`3DEP HTTP ${res.status}`);
  const data = (await res.json()) as { samples?: { locationId: number; value: string | number }[]; error?: unknown };
  if (!data.samples) throw new Error("3DEP returned no samples");
  const out = new Array<number>(points.length).fill(NaN);
  for (const s of data.samples) out[s.locationId] = Number(s.value);
  if (out.some((v) => !Number.isFinite(v))) throw new Error("3DEP samples incomplete");
  return out;
}

/** Open-Meteo (Copernicus 90 m DEM). Coarse, so it uses a 90 m step. */
async function sampleOpenMeteo(points: { lat: number; lon: number }[]): Promise<number[]> {
  const params = new URLSearchParams({
    latitude: points.map((p) => p.lat.toFixed(6)).join(","),
    longitude: points.map((p) => p.lon.toFixed(6)).join(","),
  });
  const res = await fetchThrottled(`https://api.open-meteo.com/v1/elevation?${params}`, undefined, 400, 15_000);
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = (await res.json()) as { elevation?: number[] };
  if (!data.elevation || data.elevation.length !== points.length) throw new Error("Open-Meteo bad response");
  return data.elevation;
}

/**
 * Slope percent at a point. Tries 3DEP (1 m lidar DEM, 3 attempts with backoff), then Open-Meteo (90 m).
 * Returns undefined, not an error, when both are down; the panel says "unavailable" and retries later.
 */
export async function getSlope(lat: number, lon: number): Promise<SlopeResult | undefined> {
  const key = `slope2:${coordKey(lat, lon)}`;
  const cached = await cacheGet<SlopeResult>(key);
  if (cached) return cached;
  const miss = await cacheGet<boolean>(`${key}:miss`);
  if (miss) return undefined;
  let result: SlopeResult | undefined;
  try {
    if (Date.now() < dem3dpDownUntil) throw new Error("3DEP circuit open");
    const z = await retry("3DEP", () => sample3dep(crossPoints(lat, lon, STEP_M)), 2);
    dem3dpFails = 0;
    result = { pct: slopeFromCross(z, STEP_M), source: "USGS 3DEP 1 m" };
  } catch {
    // Circuit breaker: after two failed lookups in a row, skip 3DEP for two minutes so a 40-card page doesn't wait on a dead service.
    if (Date.now() >= dem3dpDownUntil && ++dem3dpFails >= 2) {
      dem3dpDownUntil = Date.now() + 2 * 60_000;
      dem3dpFails = 0;
    }
    try {
      const z = await retry("Open-Meteo", () => sampleOpenMeteo(crossPoints(lat, lon, 90)), 2);
      result = { pct: slopeFromCross(z, 90), source: "Open-Meteo 90 m" };
    } catch {
      result = undefined;
    }
  }
  if (result) await cacheSet(key, result, TTL.land);
  else await cacheSet(`${key}:miss`, true, 5 * 60 * 1000); // don't hammer a down service
  return result;
}

export async function getSlopePct(lat: number, lon: number): Promise<number | undefined> {
  return (await getSlope(lat, lon))?.pct;
}

export { FT_PER_M };
