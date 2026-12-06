/**
 * Which of the two target counties a point is in, from the Census county outlines (the same generalized polygons the
 * bargain-ranker project uses: FIPS 21067 Fayette, 21151 Madison). A point inside a polygon is in that county; a point
 * within ~0.1 mile outside one is still accepted because the outlines are generalized to about 50 m.
 */
import countiesGeoJson from "./data/counties.json";

export type CountyName = "fayette" | "madison";
type Ring = [number, number][];
interface CountyShape {
  id: CountyName;
  fips: string;
  /** polygons[i][0] = outer ring, the rest are holes; points are [lon, lat]. */
  polygons: Ring[][];
  box: { minLat: number; maxLat: number; minLon: number; maxLon: number };
}

export const COUNTY_FIPS: Record<CountyName, string> = { fayette: "21067", madison: "21151" };
export const BOUNDARY_TOLERANCE_MI = 0.1;

/** Cheap pre-filter around each county (the outlines are only tested for points inside these boxes). */
export const COUNTY_BOXES = {
  fayette: { minLat: 37.84, maxLat: 38.22, minLon: -84.67, maxLon: -84.28 },
  madison: { minLat: 37.51, maxLat: 37.92, minLon: -84.53, maxLon: -84.07 },
} as const;

function load(): CountyShape[] {
  const out: CountyShape[] = [];
  for (const f of (countiesGeoJson as unknown as GeoJSON.FeatureCollection).features) {
    const geoid = String((f.properties as { GEOID?: string } | null)?.GEOID);
    const id = (Object.entries(COUNTY_FIPS).find(([, v]) => v === geoid)?.[0] ?? undefined) as CountyName | undefined;
    if (!id) continue;
    const g = f.geometry as GeoJSON.Polygon | GeoJSON.MultiPolygon;
    const polygons = (g.type === "Polygon" ? [g.coordinates] : g.coordinates) as Ring[][];
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const poly of polygons) for (const [lon, lat] of poly[0]) {
      minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
      minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
    }
    out.push({ id, fips: geoid, polygons, box: { minLat, maxLat, minLon, maxLon } });
  }
  return out;
}

const shapes = load();

/** The outlines' own bounding boxes (used by tests to prove COUNTY_BOXES contains them). */
export const COUNTY_OUTLINE_BOXES = Object.fromEntries(shapes.map((s) => [s.id, s.box])) as Record<CountyName, CountyShape["box"]>;

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inside(lat: number, lon: number, s: CountyShape): boolean {
  return s.polygons.some((poly) => inRing(lon, lat, poly[0]) && !poly.slice(1).some((h) => inRing(lon, lat, h)));
}

/** Miles from a point to the nearest edge of the county outline (planar approximation, fine at this scale). */
function distanceToBoundaryMi(lat: number, lon: number, s: CountyShape): number {
  const cosLat = Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (const poly of s.polygons) {
    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const ax = (ring[j][0] - lon) * cosLat, ay = ring[j][1] - lat;
        const bx = (ring[i][0] - lon) * cosLat, by = ring[i][1] - lat;
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy) * 69.0);
      }
    }
  }
  return best;
}

export function countyAt(lat: number, lon: number): CountyName | undefined {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  const near = shapes.filter((s) => {
    const b = COUNTY_BOXES[s.id];
    return lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
  });
  const hit = near.find((s) => inside(lat, lon, s));
  if (hit) return hit.id;
  let best: { id: CountyName; d: number } | undefined;
  for (const s of near) {
    const d = distanceToBoundaryMi(lat, lon, s);
    if (d <= BOUNDARY_TOLERANCE_MI && (!best || d < best.d)) best = { id: s.id, d };
  }
  return best?.id;
}
