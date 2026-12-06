export const FAYETTE_FIPS = "21067";
export const MADISON_FIPS = "21151";
export const KY_FIPS = "21";

/** Approximate county boxes used only to pick a parcel service first. */
export const COUNTY_BOXES = {
  fayette: { minLat: 37.96, maxLat: 38.17, minLon: -84.66, maxLon: -84.37 },
  madison: { minLat: 37.52, maxLat: 37.91, minLon: -84.53, maxLon: -84.12 },
} as const;

export type CountyId = "fayette" | "madison";

export function countyHint(lat: number, lon: number): CountyId | undefined {
  for (const [id, b] of Object.entries(COUNTY_BOXES) as [CountyId, (typeof COUNTY_BOXES)["fayette"]][]) {
    if (lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon) return id;
  }
  return undefined;
}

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
