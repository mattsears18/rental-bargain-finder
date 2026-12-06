import { haversineMiles } from "../geo";
import type { Comp } from "../types";

export interface OnPageSold {
  address?: string;
  lat?: number;
  lon?: number;
  price: number;
  date?: string;
  sqft?: number;
  acres?: number;
  propertyClass?: string;
}

export function compsFromOnPage(
  sold: OnPageSold[],
  q: { lat: number; lon: number; radiusMi?: number },
): Comp[] {
  const radius = q.radiusMi ?? 1;
  const out: Comp[] = [];
  for (const s of sold) {
    if (!s.price) continue;
    const distanceMi =
      s.lat != null && s.lon != null ? haversineMiles(q.lat, q.lon, s.lat, s.lon) : undefined;
    if (distanceMi != null && distanceMi > radius) continue;
    out.push({
      price: s.price,
      date: s.date,
      address: s.address,
      lat: s.lat,
      lon: s.lon,
      acres: s.acres,
      sqft: s.sqft,
      distanceMi,
      propertyClass: s.propertyClass,
      source: "zillow-on-page",
    });
  }
  return out;
}

export const zillowOnPageSource = {
  id: "zillow-on-page" as const,
  getComps: async (
    q: { lat: number; lon: number; propertyClass?: string },
    sold: OnPageSold[] = [],
  ) => compsFromOnPage(sold, q),
};
