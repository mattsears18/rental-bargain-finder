/**
 * Generates fixtures/rentcast-sale-listings.json: SYNTHETIC listings that follow the documented RentCast
 * GET /v1/listings/sale schema (https://developers.rentcast.io/reference/property-listings-schema).
 * Coordinates are real places in and around Fayette and Madison counties; addresses, prices and agents are invented.
 * Nothing here is a live listing. Deterministic (seeded) so the fixture file is reproducible.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RentcastListing } from "../src/rentcast-types";

const HERE = path.dirname(fileURLToPath(import.meta.url));
let seed = 20261206;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32);
const pick = <T,>(a: T[]): T => a[Math.floor(rnd() * a.length)];
const round = (n: number, step: number) => Math.round(n / step) * step;

interface Area {
  city: string;
  zip: string;
  county: string;
  countyFips: string;
  lat: number;
  lon: number;
  spread: number;
  n: number;
  ppsf: number;
}
const AREAS: Area[] = [
  { city: "Lexington", zip: "40502", county: "Fayette", countyFips: "067", lat: 38.0211, lon: -84.4935, spread: 0.02, n: 4, ppsf: 190 },
  { city: "Lexington", zip: "40509", county: "Fayette", countyFips: "067", lat: 38.0072, lon: -84.4074, spread: 0.025, n: 4, ppsf: 170 },
  { city: "Lexington", zip: "40511", county: "Fayette", countyFips: "067", lat: 38.1031, lon: -84.5353, spread: 0.02, n: 3, ppsf: 175 },
  { city: "Lexington", zip: "40515", county: "Fayette", countyFips: "067", lat: 37.9582, lon: -84.4301, spread: 0.02, n: 3, ppsf: 165 },
  { city: "Lexington", zip: "40505", county: "Fayette", countyFips: "067", lat: 38.0475, lon: -84.4312, spread: 0.015, n: 3, ppsf: 150 },
  { city: "Richmond", zip: "40475", county: "Madison", countyFips: "151", lat: 37.7479, lon: -84.2947, spread: 0.04, n: 6, ppsf: 140 },
  { city: "Richmond", zip: "40475", county: "Madison", countyFips: "151", lat: 37.6931, lon: -84.2503, spread: 0.04, n: 3, ppsf: 125 },
  { city: "Berea", zip: "40403", county: "Madison", countyFips: "151", lat: 37.5687, lon: -84.2963, spread: 0.03, n: 4, ppsf: 135 },
  { city: "Waco", zip: "40385", county: "Madison", countyFips: "151", lat: 37.7867, lon: -84.1727, spread: 0.03, n: 2, ppsf: 120 },
  // Neighboring counties that sit inside the search circles: must be filtered out by the polygon check.
  { city: "Nicholasville", zip: "40356", county: "Jessamine", countyFips: "113", lat: 37.8806, lon: -84.573, spread: 0.02, n: 3, ppsf: 160 },
  { city: "Georgetown", zip: "40324", county: "Scott", countyFips: "209", lat: 38.2098, lon: -84.5588, spread: 0.02, n: 2, ppsf: 165 },
  { city: "Winchester", zip: "40391", county: "Clark", countyFips: "049", lat: 37.99, lon: -84.18, spread: 0.02, n: 2, ppsf: 130 },
  { city: "Paris", zip: "40361", county: "Bourbon", countyFips: "017", lat: 38.2098, lon: -84.2533, spread: 0.02, n: 1, ppsf: 125 },
  { city: "Lancaster", zip: "40444", county: "Garrard", countyFips: "079", lat: 37.6248, lon: -84.5775, spread: 0.02, n: 1, ppsf: 120 },
  // Overlap zone of the two circles (Fayette SE / Madison N): returned by both searches, must dedupe.
  { city: "Lexington", zip: "40509", county: "Fayette", countyFips: "067", lat: 37.9, lon: -84.4, spread: 0.02, n: 2, ppsf: 150 },
];
const STREETS = ["Maple Ln", "Old Frankfort Pike", "Tates Creek Rd", "Cedar Ridge Dr", "Mason Headley Rd", "Boonesboro Ave", "Barnes Mill Rd", "Walnut Hill Ct", "Eastern Bypass", "Clays Ferry Rd", "Fox Run", "Hickory Hollow Rd", "Lakeview Dr", "Pine St", "Meadowbrook Dr"];
const AGENTS = ["Avery Holt", "Dana Whitfield", "Jordan Keene", "Morgan Reese", "Taylor Brandt"];
const OFFICES = ["Bluegrass Home Partners", "Kentucky River Realty", "Cardinal Row Properties"];
const NOW = Date.parse("2026-12-05T13:00:00.000Z");
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 864e5).toISOString().replace(/T.*/, "T00:00:00.000Z");
const ymd = (daysAgo: number) => iso(daysAgo).slice(0, 10);

const out: RentcastListing[] = [];
let n = 0;
for (const a of AREAS) {
  for (let i = 0; i < a.n; i++) {
    n++;
    const type = rnd() < 0.08 ? "Land" : rnd() < 0.1 ? "Condo" : rnd() < 0.08 ? "Townhouse" : rnd() < 0.06 ? "Multi-Family" : rnd() < 0.05 ? "Manufactured" : "Single Family";
    const sqft = type === "Land" ? undefined : round(900 + rnd() * 2600, 10);
    const lotSize = type === "Land" ? round(43560 * (1 + rnd() * 12), 100) : round(5000 + rnd() * 30000, 50);
    const price = type === "Land" ? round(a.ppsf * 80 * (0.7 + rnd() * 0.9) + 20000, 500) : round((sqft ?? 1500) * a.ppsf * (0.75 + rnd() * 0.5), 500);
    const num = 100 + Math.floor(rnd() * 5800);
    const street = pick(STREETS);
    const line1 = `${num} ${street}`;
    const lat = +(a.lat + (rnd() - 0.5) * 2 * a.spread).toFixed(6);
    const lon = +(a.lon + (rnd() - 0.5) * 2 * a.spread).toFixed(6);
    const dom = Math.floor(rnd() < 0.3 ? 60 + rnd() * 140 : rnd() * 50) + 1;
    const listedAgo = dom;
    const cuts = dom > 45 && rnd() < 0.6 ? 1 + Math.floor(rnd() * 2) : 0;
    const history: NonNullable<RentcastListing["history"]> = {};
    let p = price;
    const steps: number[] = [price];
    for (let c = 0; c < cuts; c++) steps.unshift(round(steps[0] * (1.04 + rnd() * 0.06), 500));
    const spacing = Math.floor(listedAgo / (steps.length + 0.0001));
    steps.forEach((sp, idx) => {
      const d = ymd(listedAgo - idx * Math.max(spacing, 1));
      history[d] = { event: "Sale Listing", price: sp, listingType: "Standard", listedDate: iso(listedAgo), removedDate: null, daysOnMarket: dom };
      p = sp;
    });
    void p;
    const id = `${line1.replace(/ /g, "-")},-${a.city},-KY-${a.zip}`;
    const rec: RentcastListing = {
      id,
      formattedAddress: `${line1}, ${a.city}, KY ${a.zip}`,
      addressLine1: line1,
      addressLine2: null,
      city: a.city,
      state: "KY",
      stateFips: "21",
      zipCode: a.zip,
      county: a.county,
      countyFips: a.countyFips,
      latitude: lat,
      longitude: lon,
      propertyType: type,
      ...(type === "Land" ? {} : { bedrooms: 2 + Math.floor(rnd() * 4), bathrooms: pick([1, 1.5, 2, 2.5, 3]), squareFootage: sqft, yearBuilt: 1950 + Math.floor(rnd() * 74) }),
      lotSize,
      status: "Active",
      price,
      listingType: rnd() < 0.05 ? "Foreclosure" : rnd() < 0.05 ? "New Construction" : "Standard",
      listedDate: iso(listedAgo),
      removedDate: null,
      createdDate: iso(listedAgo + 30),
      lastSeenDate: new Date(NOW - Math.floor(rnd() * 20) * 36e5).toISOString(),
      daysOnMarket: dom,
      mlsName: "Lexington-Fayette MLS (fixture)",
      mlsNumber: String(2600000 + n * 37),
      listingAgent: { name: pick(AGENTS), phone: "5555550100", email: "agent@example.com", website: "https://example.com" },
      listingOffice: { name: pick(OFFICES), phone: "5555550101", email: "office@example.com", website: "https://example.com" },
      history,
    };
    if (rnd() < 0.2) rec.hoa = { fee: pick([25, 40, 65, 120]) };
    out.push(rec);
  }
}

// Hand-built edge cases the pipeline must handle.
const base = out[0];
out.push({ ...base, id: "EDGE-inactive,-Lexington,-KY-40502", formattedAddress: "1 Inactive Ct, Lexington, KY 40502", status: "Inactive", removedDate: iso(3) });
out.push({ ...base, id: "EDGE-noprice,-Lexington,-KY-40502", formattedAddress: "2 No Price Ct, Lexington, KY 40502", price: undefined });
out.push({ ...base, id: "EDGE-nocoords,-Lexington,-KY-40502", formattedAddress: "3 No Coords Ct, Lexington, KY 40502", latitude: undefined, longitude: undefined });
out.push({ ...base, id: "EDGE-fipsliar,-Lexington,-KY-40502", formattedAddress: "4 Wrong County Text Ct, Lexington, KY 40502", county: "Madison", countyFips: "151" });

fs.mkdirSync(path.join(HERE, "../fixtures"), { recursive: true });
const file = path.join(HERE, "../fixtures/rentcast-sale-listings.json");
fs.writeFileSync(file, JSON.stringify(out, null, 1));
console.log(`wrote ${out.length} synthetic listings to ${file}`);
