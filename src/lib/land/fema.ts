import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";
import type { FloodInfo } from "../types";

const URL =
  "https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28/query";

export async function getFlood(lat: number, lon: number): Promise<FloodInfo | undefined> {
  const key = `fema:${coordKey(lat, lon)}`;
  const cached = await cacheGet<FloodInfo>(key);
  if (cached) return cached;
  const params = new URLSearchParams({
    geometry: `${lon},${lat}`,
    geometryType: "esriGeometryPoint",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    outFields: "FLD_ZONE,ZONE_SUBTY,SFHA_TF",
    returnGeometry: "false",
    f: "json",
  });
  const res = await fetchThrottled(`${URL}?${params}`);
  if (!res.ok) throw new Error(`FEMA HTTP ${res.status}`);
  const data = (await res.json()) as {
    error?: unknown;
    features?: { attributes: { FLD_ZONE?: string; ZONE_SUBTY?: string; SFHA_TF?: string } }[];
  };
  if (data.error) throw new Error("FEMA query error");
  const a = data.features?.[0]?.attributes;
  if (!a?.FLD_ZONE) return undefined;
  const subtype = a.ZONE_SUBTY ?? "";
  const info: FloodInfo = {
    zone: a.FLD_ZONE,
    subtype,
    floodway: /floodway/i.test(subtype),
    sfha: a.SFHA_TF === "T",
  };
  await cacheSet(key, info, TTL.land);
  return info;
}
