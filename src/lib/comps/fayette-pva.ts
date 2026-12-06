import { haversineMiles } from "../geo";
import type { Comp, ReportType } from "../types";

export interface FayetteSale {
  id: string;
  price: number;
  date?: string | null;
  address?: string | null;
  zip?: string | null;
  acres?: number | null;
  sqft?: number | null;
  units?: number | null;
  reportType: ReportType;
  saleType?: string | null;
  multipleProperties?: boolean;
  lat?: number | null;
  lon?: number | null;
  propertyClass?: string | null;
  source?: string;
}

export interface FayetteBundle {
  generatedAt: string;
  sales: FayetteSale[];
}

let bundlePromise: Promise<FayetteBundle> | undefined;

export async function loadFayetteBundle(): Promise<FayetteBundle> {
  if (!bundlePromise) {
    const url =
      typeof chrome !== "undefined" && chrome.runtime?.getURL
        ? chrome.runtime.getURL("data/fayette-sales.json")
        : new URL("../../data/fayette-sales.json", import.meta.url).href;
    bundlePromise = fetch(url).then((r) => {
      if (!r.ok) throw new Error(`Fayette sales bundle HTTP ${r.status}`);
      return r.json();
    });
  }
  return bundlePromise;
}

/** Test helper: inject a bundle without fetching. */
export function setFayetteBundle(bundle: FayetteBundle | undefined): void {
  bundlePromise = bundle ? Promise.resolve(bundle) : undefined;
}

export async function getFayetteComps(q: {
  lat: number;
  lon: number;
  propertyClass?: string;
  radiusMi?: number;
}): Promise<Comp[]> {
  const bundle = await loadFayetteBundle();
  const radius = q.radiusMi ?? 1;
  const out: Comp[] = [];
  for (const s of bundle.sales) {
    if (s.lat == null || s.lon == null || !s.price) continue;
    const distanceMi = haversineMiles(q.lat, q.lon, s.lat, s.lon);
    if (distanceMi > radius) continue;
    out.push({
      id: s.id,
      price: s.price,
      date: s.date ?? undefined,
      address: s.address ?? undefined,
      lat: s.lat,
      lon: s.lon,
      acres: s.acres ?? undefined,
      sqft: s.sqft ?? undefined,
      units: s.units ?? undefined,
      distanceMi,
      propertyClass: s.propertyClass ?? undefined,
      reportType: s.reportType,
      saleType: s.saleType ?? undefined,
      multipleProperties: Boolean(s.multipleProperties),
      source: "fayette-pva",
    });
  }
  out.sort((a, b) => (a.distanceMi ?? 0) - (b.distanceMi ?? 0));
  return out;
}

export const fayettePvaSource = {
  id: "fayette-pva" as const,
  getComps: getFayetteComps,
};
