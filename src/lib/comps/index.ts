import { countyHint } from "../geo";
import type { Comp } from "../types";
import { getFayetteComps } from "./fayette-pva";
import { compsFromOnPage, type OnPageSold } from "./zillow-on-page";

export type { OnPageSold } from "./zillow-on-page";

export interface CompsQuery {
  lat: number;
  lon: number;
  propertyClass?: string;
  soldOnPage?: OnPageSold[];
}

/**
 * Fayette PVA official sales are primary when the pin is in Fayette County.
 * On-page Zillow solds are the Madison source and the Fayette fallback.
 */
export async function getComps(q: CompsQuery): Promise<{ comps: Comp[]; primary: string }> {
  const county = countyHint(q.lat, q.lon);
  const page = compsFromOnPage(q.soldOnPage ?? [], q);
  if (county === "fayette") {
    try {
      const official = await getFayetteComps(q);
      if (official.length) return { comps: official, primary: "fayette-pva" };
    } catch {
      // Fall through to on-page solds.
    }
    return { comps: page, primary: "zillow-on-page" };
  }
  return { comps: page, primary: "zillow-on-page" };
}
