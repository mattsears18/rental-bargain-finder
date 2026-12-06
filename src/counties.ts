import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { haversineMiles } from "@engine/geo";

export type CountyName = "fayette" | "madison";
type Ring = [number, number][];
interface CountyShape {
  id: CountyName;
  fips: string;
  /** polygons[i][0] = outer ring, rest = holes; points are [lon, lat]. */
  polygons: Ring[][];
}

export const COUNTY_FIPS: Record<CountyName, string> = { fayette: "21067", madison: "21151" };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const COUNTIES_PATH = path.resolve(HERE, "../data/counties.geojson");

let cached: CountyShape[] | undefined;

export function loadCounties(file = COUNTIES_PATH): CountyShape[] {
  if (cached && file === COUNTIES_PATH) return cached;
  const gj = JSON.parse(fs.readFileSync(file, "utf8")) as GeoJSON.FeatureCollection;
  const out: CountyShape[] = [];
  for (const f of gj.features) {
    const geoid = String((f.properties as { GEOID?: string }).GEOID);
    const id = (Object.entries(COUNTY_FIPS).find(([, v]) => v === geoid)?.[0] ?? undefined) as CountyName | undefined;
    if (!id) continue;
    const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
    const polygons = (g.type === "Polygon" ? [g.coordinates] : g.coordinates) as Ring[][];
    out.push({ id, fips: geoid, polygons });
  }
  if (file === COUNTIES_PATH) cached = out;
  return out;
}

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInCounty(lat: number, lon: number, shape: CountyShape): boolean {
  return shape.polygons.some((poly) => inRing(lon, lat, poly[0]) && !poly.slice(1).some((h) => inRing(lon, lat, h)));
}

/** Distance in miles from a point to the nearest vertex-edge of the county outline (planar approximation, fine at this scale). */
export function distanceToBoundaryMi(lat: number, lon: number, shape: CountyShape): number {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (const poly of shape.polygons) {
    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const ax = (ring[j][0] - lon) * cosLat;
        const ay = ring[j][1] - lat;
        const bx = (ring[i][0] - lon) * cosLat;
        const by = ring[i][1] - lat;
        const dx = bx - ax;
        const dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
        const px = ax + t * dx;
        const py = ay + t * dy;
        best = Math.min(best, Math.hypot(px, py) * 69.0);
      }
    }
  }
  return best;
}

export interface CountyDecision {
  county?: CountyName;
  how: "polygon" | "fips-near-boundary" | "fips-no-coords" | "outside" | "unknown";
}

/** Max distance outside the (generalized, ~50 m) county outline we still accept when the record's own FIPS agrees. */
export const BOUNDARY_TOLERANCE_MI = 0.1;

/**
 * Which of the two target counties a listing belongs to. Location wins: a point inside a county polygon is in it,
 * whatever the record's county text says. The record's FIPS only rescues points within BOUNDARY_TOLERANCE_MI of the
 * outline (the polygon is generalized) or records with no coordinates.
 */
export function classifyCounty(
  l: { latitude?: number; longitude?: number; stateFips?: string; countyFips?: string; state?: string },
  shapes = loadCounties(),
): CountyDecision {
  const recordFips =
    l.countyFips && /^\d{3}$/.test(l.countyFips)
      ? `${l.stateFips ?? (l.state === "KY" ? "21" : "")}${l.countyFips}`
      : l.countyFips && /^\d{5}$/.test(l.countyFips)
        ? l.countyFips
        : undefined;
  const hasCoords = Number.isFinite(l.latitude) && Number.isFinite(l.longitude);
  if (!hasCoords) {
    const s = shapes.find((x) => x.fips === recordFips);
    return s ? { county: s.id, how: "fips-no-coords" } : { how: "unknown" };
  }
  const lat = l.latitude as number;
  const lon = l.longitude as number;
  const hit = shapes.find((s) => pointInCounty(lat, lon, s));
  if (hit) return { county: hit.id, how: "polygon" };
  const claimed = shapes.find((x) => x.fips === recordFips);
  if (claimed && distanceToBoundaryMi(lat, lon, claimed) <= BOUNDARY_TOLERANCE_MI) {
    return { county: claimed.id, how: "fips-near-boundary" };
  }
  return { how: "outside" };
}

export { haversineMiles };
