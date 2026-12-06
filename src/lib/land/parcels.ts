import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { countyHint, type CountyId } from "../geo";
import { fetchThrottled } from "../rate-limit";
import type { ParcelInfo } from "../types";

const FAYETTE =
  "https://services1.arcgis.com/Mg7DLdfYcSWIaDnu/arcgis/rest/services/Parcel/FeatureServer/0/query";
const MADISON =
  "https://arcserver.madisoncountyky.us/arcgis/rest/services/County_Web_Maps/County_Parcels/MapServer/1/query";

async function query(
  url: string,
  lat: number,
  lon: number,
  outFields: string,
): Promise<{ attributes: Record<string, unknown>; geometry?: GeoJSON.Polygon | GeoJSON.MultiPolygon } | undefined> {
  const params = new URLSearchParams({
    geometry: `${lon},${lat}`,
    geometryType: "esriGeometryPoint",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    outFields,
    returnGeometry: "true",
    outSR: "4326",
    f: "geojson",
    resultRecordCount: "1",
  });
  const res = await fetchThrottled(`${url}?${params}`);
  if (!res.ok) throw new Error(`Parcel HTTP ${res.status}`);
  const data = (await res.json()) as {
    error?: unknown;
    features?: { properties: Record<string, unknown>; geometry?: GeoJSON.Polygon | GeoJSON.MultiPolygon }[];
  };
  if (data.error) throw new Error("Parcel query error");
  const f = data.features?.[0];
  if (!f) return undefined;
  return { attributes: f.properties, geometry: f.geometry };
}

function fromFayette(a: Record<string, unknown>, geometry?: ParcelInfo["geometry"]): ParcelInfo {
  return {
    county: "fayette",
    id: String(a.PVANUM ?? ""),
    address: a.ADDRESS ? String(a.ADDRESS) : undefined,
    acres: typeof a.PVA_ACRE === "number" ? a.PVA_ACRE : a.PVA_ACRE != null ? Number(a.PVA_ACRE) : undefined,
    propertyClass: a.CLASS ? String(a.CLASS) : undefined,
    taxDistrict: a.TAX ? String(a.TAX) : undefined,
    geometry,
  };
}

function fromMadison(a: Record<string, unknown>, geometry?: ParcelInfo["geometry"]): ParcelInfo {
  return {
    county: "madison",
    id: String(a.Parcel_ID ?? a.PARCEL_ID ?? ""),
    acres: typeof a.Acres === "number" ? a.Acres : a.Acres != null ? Number(a.Acres) : undefined,
    zoning: a.Zoning ? String(a.Zoning) : undefined,
    taxDistrict: a.District ? String(a.District) : undefined,
    geometry,
  };
}

export async function getParcel(lat: number, lon: number): Promise<ParcelInfo | undefined> {
  const key = `parcel:${coordKey(lat, lon, 5)}`;
  const cached = await cacheGet<ParcelInfo>(key);
  if (cached) return cached;
  const hint = countyHint(lat, lon);
  const order: CountyId[] = hint === "madison" ? ["madison", "fayette"] : ["fayette", "madison"];
  for (const county of order) {
    try {
      if (county === "fayette") {
        const hit = await query(FAYETTE, lat, lon, "PVANUM,ADDRESS,UNIT,CLASS,PVA_ACRE,TAX");
        if (hit?.attributes?.PVANUM) {
          const info = fromFayette(hit.attributes, hit.geometry);
          await cacheSet(key, info, TTL.parcel);
          return info;
        }
      } else {
        const hit = await query(MADISON, lat, lon, "Parcel_ID,Acres,District,Zoning");
        if (hit?.attributes && (hit.attributes.Parcel_ID || hit.attributes.PARCEL_ID)) {
          const info = fromMadison(hit.attributes, hit.geometry);
          await cacheSet(key, info, TTL.parcel);
          return info;
        }
      }
    } catch {
      // Try the other county.
    }
  }
  return undefined;
}
