import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";
import type { ParcelInfo } from "../types";

const ROADS = "https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/8/query";
// MTFCC: S1100 primary, S1200 secondary, S1400 local street, S1740 private road.
const ACCESS = new Set(["S1100", "S1200", "S1400", "S1740"]);

export interface Frontage {
  /** True when a named road is within ~30 m of the parcel boundary (centerline to lot line). */
  hasRoad: boolean;
  road?: string;
  /** "parcel" is reliable. "pin" only looked 45 m around the Zillow pin, so a miss proves nothing. */
  basis: "parcel" | "pin";
}

/** Boundary sample: every vertex plus every edge midpoint, capped at ~80 points. */
function boundaryPoints(geom: ParcelInfo["geometry"]): [number, number][] {
  if (!geom) return [];
  const ring = geom.type === "Polygon" ? geom.coordinates[0] : geom.coordinates[0]?.[0];
  const pts = (ring ?? []) as [number, number][];
  const out: [number, number][] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    out.push(pts[i], [(pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2]);
  }
  if (out.length <= 80) return out;
  const step = Math.ceil(out.length / 80);
  return out.filter((_, i) => i % step === 0);
}

async function query(body: Record<string, string>): Promise<{ name: string; mtfcc: string }[]> {
  const res = await fetchThrottled(
    ROADS,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        inSR: "4326",
        spatialRel: "esriSpatialRelIntersects",
        units: "esriSRUnit_Meter",
        outFields: "NAME,MTFCC",
        returnGeometry: "false",
        f: "json",
        ...body,
      }),
    },
    300,
    15_000,
  );
  if (!res.ok) throw new Error(`TIGERweb HTTP ${res.status}`);
  const data = (await res.json()) as { error?: unknown; features?: { attributes: { NAME?: string; MTFCC?: string } }[] };
  if (data.error) throw new Error("TIGERweb query error");
  return (data.features ?? []).map((f) => ({ name: f.attributes.NAME ?? "", mtfcc: f.attributes.MTFCC ?? "" }));
}

/**
 * Road frontage from Census TIGERweb local roads (free, fast, no key). Overpass was dropped: its public servers
 * time out. Prefers the parcel boundary (vertices and edge midpoints). Returns undefined if the service is down (shown as "not checked").
 */
export async function getFrontage(lat: number, lon: number, parcel?: ParcelInfo): Promise<Frontage | undefined> {
  const ring = boundaryPoints(parcel?.geometry);
  const key = `front3:${parcel?.id ?? coordKey(lat, lon)}:${ring.length ? "p" : "n"}`;
  const cached = await cacheGet<Frontage>(key);
  if (cached) return cached;
  try {
    let roads: { name: string; mtfcc: string }[];
    let basis: Frontage["basis"];
    if (ring.length >= 3) {
      roads = await query({
        geometry: JSON.stringify({ points: ring, spatialReference: { wkid: 4326 } }),
        geometryType: "esriGeometryMultipoint",
        distance: "30",
      });
      basis = "parcel";
    } else {
      roads = await query({ geometry: `${lon},${lat}`, geometryType: "esriGeometryPoint", distance: "45" });
      basis = "pin";
    }
    const hit = roads.find((r) => ACCESS.has(r.mtfcc) && r.name);
    const out: Frontage = { hasRoad: !!hit, road: hit?.name, basis };
    await cacheSet(key, out, TTL.land);
    return out;
  } catch {
    return undefined;
  }
}

/** Boolean for the score. Only a parcel-based miss counts as "no frontage"; a pin-only miss is unknown. */
export function frontageForScore(f?: Frontage): boolean | null {
  if (!f) return null;
  if (f.hasRoad) return true;
  return f.basis === "parcel" ? false : null;
}
