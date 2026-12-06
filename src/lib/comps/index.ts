import { countyHint } from "../geo";
import type { Comp } from "../types";
import { getFayetteComps } from "./fayette-pva";

export interface CompsQuery {
  lat: number;
  lon: number;
  propertyClass?: string;
}

/**
 * Comps come only from sources that depend on the property's location, never on what else is on screen:
 * Fayette County PVA official sales within a fixed radius of a Fayette pin. Everywhere else (Madison County has no
 * official sales feed) the score uses the Zestimate and the ACS+FHFA area baseline instead of comps.
 */
export async function getComps(q: CompsQuery): Promise<{ comps: Comp[]; primary: string }> {
  if (countyHint(q.lat, q.lon) === "fayette") {
    try {
      const official = await getFayetteComps(q);
      if (official.length) return { comps: official, primary: "fayette-pva" };
    } catch {
      // no official comps available
    }
  }
  return { comps: [], primary: "none" };
}
