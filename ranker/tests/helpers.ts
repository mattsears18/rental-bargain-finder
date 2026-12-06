import type { LandCheck, Comp } from "@engine/types";
import type { EngineDeps } from "../src/scorer";
import type { RentcastListing } from "../src/rentcast-types";
import { liveDeps } from "../src/scorer";

export const NOW = new Date("2026-12-06T12:00:00-05:00");

export function rc(over: Partial<RentcastListing> = {}): RentcastListing {
  return {
    id: "100-Test-St,-Lexington,-KY-40502",
    formattedAddress: "100 Test St, Lexington, KY 40502",
    addressLine1: "100 Test St",
    addressLine2: null,
    city: "Lexington",
    state: "KY",
    stateFips: "21",
    zipCode: "40502",
    county: "Fayette",
    countyFips: "067",
    latitude: 38.0211,
    longitude: -84.4935,
    propertyType: "Single Family",
    bedrooms: 3,
    bathrooms: 2,
    squareFootage: 1800,
    lotSize: 10890,
    yearBuilt: 1985,
    status: "Active",
    price: 300000,
    listingType: "Standard",
    listedDate: "2026-11-01T00:00:00.000Z",
    removedDate: null,
    createdDate: "2026-11-01T00:00:00.000Z",
    lastSeenDate: "2026-12-05T13:00:00.000Z",
    daysOnMarket: 35,
    mlsName: "TestMLS",
    mlsNumber: "1234567",
    history: { "2026-11-01": { event: "Sale Listing", price: 300000, listingType: "Standard", listedDate: "2026-11-01T00:00:00.000Z", removedDate: null, daysOnMarket: 35 } },
    ...over,
  };
}

/** Land checks that never touch the network. Records every call. */
export function stubDeps(land: Partial<LandCheck> = {}, comps: Comp[] = []): EngineDeps & { calls: { land: number; slope: number; comps: unknown[] } } {
  const calls = { land: 0, slope: 0, comps: [] as unknown[] };
  return {
    calls,
    async getLandCheck() {
      calls.land++;
      return { errors: [], epaSites: [], unavailable: [], acsMedian: 250000, fhfaFactor: 1, ...land };
    },
    async getSlope() {
      calls.slope++;
      return { pct: 3, source: "stub" };
    },
    async getComps(q) {
      calls.comps.push(q);
      return { comps, primary: comps.length ? "stub" : "none" };
    },
  };
}

export { liveDeps };
