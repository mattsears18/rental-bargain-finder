import { countyAt } from "./counties";
export const FAYETTE_FIPS = "21067";
export const MADISON_FIPS = "21151";
export const KY_FIPS = "21";

export type CountyId = "fayette" | "madison";

/** The target county a point is in (Census county outlines), or undefined outside both. */
export function countyHint(lat: number, lon: number): CountyId | undefined {
  return countyAt(lat, lon);
}

export { COUNTY_BOXES } from "./counties";

export function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function destPoint(lat: number, lon: number, eastM: number, northM: number): { lat: number; lon: number } {
  const dLat = northM / 111_320;
  const dLon = eastM / (111_320 * Math.cos((lat * Math.PI) / 180));
  return { lat: lat + dLat, lon: lon + dLon };
}

export function median(values: number[]): number | undefined {
  if (!values.length) return undefined;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function milesToDegLat(mi: number): number {
  return mi / 69.0;
}
