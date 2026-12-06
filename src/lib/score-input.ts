import type { Comp, LandCheck, Listing, ScoreInput } from "./types";

/**
 * Typical days on market for Madison/Fayette listings. A fixed constant on purpose: it used to be the median of
 * whatever listings were on screen, which made a property's score change when the map moved.
 */
export const AREA_MEDIAN_DOM = 35;

/**
 * Everything the score is allowed to depend on: this listing's own fields, this location's comps and land checks.
 * Nothing about the current viewport, siblings or search is an input, so the same listing always gets the same score.
 */
export function buildScoreInput(listing: Listing, land: LandCheck | undefined, comps: Comp[]): ScoreInput | undefined {
  if (!listing.listPrice) return undefined;
  return {
    listPrice: listing.listPrice,
    livingAreaSqft: listing.livingAreaSqft,
    lotAcres: listing.lotAcres ?? land?.parcel?.acres,
    propertyClass: listing.propertyClass ?? land?.parcel?.propertyClass,
    zestimate: listing.zestimate,
    comps,
    acsMedian: land?.acsMedian,
    fhfaFactor: land?.fhfaFactor,
    flood: land?.flood,
    slopePct: land?.slopePct,
    septic: land?.soil?.septic,
    epaSites: land?.epaSites,
    roadFrontage: land?.roadFrontage,
    daysOnMarket: listing.daysOnMarket,
    areaMedianDom: AREA_MEDIAN_DOM,
    priceCuts: listing.priceCuts,
    originalList: listing.originalList,
    description: listing.description,
  };
}
