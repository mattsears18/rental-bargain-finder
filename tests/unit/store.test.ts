import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  MAX_SAVED,
  classifyType,
  countyOf,
  isForSale,
  isStale,
  prune,
  rankSaved,
  toRecord,
  upsert,
  zillowUrl,
  DEFAULT_FILTERS,
  type SavedListing,
  type SavedMap,
} from "../../src/lib/store";
import type { Listing } from "../../src/lib/types";

const NOW = Date.UTC(2026, 11, 6, 12);

function rec(over: Partial<SavedListing> & { key: string }): SavedListing {
  return {
    zpid: over.key,
    address: `${over.key} Main St`,
    county: "fayette",
    type: "house",
    price: 300_000,
    expected: 330_000,
    gap: 0.09,
    score: 60,
    confidence: "medium",
    reason: "9% under zestimate",
    lat: 38.03,
    lon: -84.5,
    url: `https://www.zillow.com/homedetails/${over.key}_zpid/`,
    stage: "full",
    final: true,
    firstSeen: NOW,
    lastSeen: NOW,
    ...over,
  };
}

const listing: Listing = {
  key: "zpid:1",
  zpid: "1",
  address: "1 Main St, Lexington, KY 40502",
  lat: 38.03,
  lon: -84.5,
  listPrice: 300_000,
  homeType: "SINGLE_FAMILY",
  status: "FOR_SALE",
  url: "/homedetails/1-Main-St/1_zpid/",
};
const score = { score: 72, confidence: "medium" as const, gap: 0.0912, expected: 330_000, reason: "9% under zestimate" };

describe("saved record", () => {
  it("builds a compact record with an absolute Zillow URL and county from the coordinates", () => {
    const r = toRecord({ listing, score, stage: "quick", final: false }, NOW)!;
    expect(r).toMatchObject({ key: "zpid:1", county: "fayette", type: "house", price: 300_000, expected: 330_000, score: 72, final: false });
    expect(r.url).toBe("https://www.zillow.com/homedetails/1-Main-St/1_zpid/");
    expect(r.gap).toBeCloseTo(0.091, 3);
    expect(r.firstSeen).toBe(NOW);
  });

  it("prefers the parcel county over the bounding-box guess", () => {
    expect(countyOf(38.03, -84.5, "madison")).toBe("madison");
    expect(countyOf(37.74, -84.2)).toBe("madison");
    expect(countyOf(38.03, -84.5)).toBe("fayette");
  });

  it("does not save listings outside both counties, sold or rental results, or no-data scores", () => {
    expect(toRecord({ listing: { ...listing, lat: 38.4, lon: -84.2 }, score, stage: "quick", final: false }, NOW)).toBeUndefined(); // Bourbon/Nicholas area
    expect(toRecord({ listing: { ...listing, status: "RECENTLY_SOLD" }, score, stage: "quick", final: false }, NOW)).toBeUndefined();
    expect(toRecord({ listing, score: { ...score, score: -1 }, stage: "quick", final: false }, NOW)).toBeUndefined();
    expect(isForSale("FOR_RENT")).toBe(false);
    expect(isForSale("PENDING")).toBe(true);
  });

  it("truncates long reasons and builds a fallback URL from the zpid", () => {
    const r = toRecord({ listing: { ...listing, url: undefined }, score: { ...score, reason: "x".repeat(400) }, stage: "quick", final: false }, NOW)!;
    expect(r.reason.length).toBeLessThanOrEqual(140);
    expect(r.url).toBe("https://www.zillow.com/homedetails/1_zpid/");
    expect(zillowUrl({})).toBe("https://www.zillow.com/");
  });

  it("classifies Zillow home types", () => {
    expect(classifyType("SINGLE_FAMILY")).toBe("house");
    expect(classifyType("TOWNHOUSE")).toBe("townhome");
    expect(classifyType("MULTI_FAMILY")).toBe("multi");
    expect(classifyType("LOT")).toBe("land");
    expect(classifyType("MANUFACTURED")).toBe("manufactured");
    expect(classifyType(undefined, "land")).toBe("land");
    expect(classifyType(undefined, undefined)).toBe("other");
  });
});

describe("store updates and size", () => {
  it("keeps firstSeen, moves lastSeen, and never downgrades the stage", () => {
    const map: SavedMap = {};
    upsert(map, rec({ key: "a", firstSeen: NOW - 5 * DAY_MS, lastSeen: NOW - 5 * DAY_MS, stage: "full", score: 50 }));
    upsert(map, rec({ key: "a", stage: "quick", score: 55, final: false }));
    expect(map.a.firstSeen).toBe(NOW - 5 * DAY_MS);
    expect(map.a.lastSeen).toBe(NOW);
    expect(map.a.score).toBe(55);
    expect(map.a.stage).toBe("full");
  });

  it("prunes to the cap by dropping the least recently seen", () => {
    const map: SavedMap = {};
    for (let i = 0; i < 10; i++) upsert(map, rec({ key: `k${i}`, lastSeen: NOW - i * DAY_MS }));
    expect(prune(map, 4)).toBe(6);
    expect(Object.keys(map).sort()).toEqual(["k0", "k1", "k2", "k3"]);
    expect(prune(map, 4)).toBe(0);
  });

  it("stays small: a full store of MAX_SAVED (10,000) records is only a few MB (unlimitedStorage permission)", () => {
    const map: SavedMap = {};
    for (let i = 0; i < MAX_SAVED; i++) upsert(map, rec({ key: `zpid:${100000 + i}`, address: `${1000 + i} Longer Street Name Dr, Lexington, KY 40517`, reason: "9% under zestimate, out of flood zone, septic very limited soils" }));
    expect(JSON.stringify(map).length).toBeLessThan(6_000_000);
  });
});

describe("stale logic", () => {
  it("is stale at exactly 7 days and fresh at 6 days 23 hours", () => {
    expect(isStale({ lastSeen: NOW - 7 * DAY_MS }, NOW)).toBe(true);
    expect(isStale({ lastSeen: NOW - (7 * DAY_MS - 3_600_000) }, NOW)).toBe(false);
    expect(isStale({ lastSeen: NOW }, NOW)).toBe(false);
  });
});

describe("ranking and filters", () => {
  const rows = [
    rec({ key: "a", score: 90, county: "fayette", type: "house", price: 250_000 }),
    rec({ key: "b", score: 80, county: "madison", type: "land", price: 60_000 }),
    rec({ key: "c", score: 80, county: "madison", type: "house", price: 180_000, gap: 0.3 }),
    rec({ key: "d", score: 95, county: "fayette", type: "house", price: 400_000, lastSeen: NOW - 9 * DAY_MS }), // stale
    rec({ key: "e", score: 70, county: "fayette", type: "condo", price: 150_000 }),
    rec({ key: "f", score: -1, county: "fayette" }), // no-data score never ranks
  ];
  const keys = (f: Partial<typeof DEFAULT_FILTERS>) => rankSaved(rows, { ...DEFAULT_FILTERS, ...f }, NOW).rows.map((r) => r.key);

  it("ranks by score, then gap, and hides stale listings by default", () => {
    expect(keys({})).toEqual(["a", "c", "b", "e"]);
    const r = rankSaved(rows, DEFAULT_FILTERS, NOW);
    expect(r.hiddenStale).toBe(1);
    expect(r.stale).toBe(1);
    expect(r.total).toBe(6);
  });

  it("shows stale listings, ranked with the rest, when asked", () => {
    expect(keys({ showStale: true })).toEqual(["d", "a", "c", "b", "e"]);
  });

  it("filters by county, type and price range", () => {
    expect(keys({ county: "madison" })).toEqual(["c", "b"]);
    expect(keys({ county: "fayette" })).toEqual(["a", "e"]);
    expect(keys({ types: ["land"] })).toEqual(["b"]);
    expect(keys({ minPrice: 160_000, maxPrice: 260_000 })).toEqual(["a", "c"]);
    expect(keys({ county: "madison", types: ["house"], maxPrice: 200_000 })).toEqual(["c"]);
    expect(keys({ maxPrice: 1000 })).toEqual([]);
  });

  it("counts only matching stale listings as hidden", () => {
    expect(rankSaved(rows, { ...DEFAULT_FILTERS, county: "madison" }, NOW).hiddenStale).toBe(0);
    expect(rankSaved(rows, { ...DEFAULT_FILTERS, county: "fayette" }, NOW).hiddenStale).toBe(1);
  });
});

describe("investment sort and 1% filter", () => {
  it("sorts by rent-to-price with missing rent last, and can keep only 1% rule passes", () => {
    const now = Date.UTC(2026, 11, 6);
    const rows = [
      rec({ key: "none", score: 99, rentRatio: undefined, investScore: undefined }),
      rec({ key: "best", score: 40, rentRatio: 0.0112, ratioPct: "1.12%", onePct: "pass", investScore: 88, cashFlow: 200 }),
      rec({ key: "mid", score: 80, rentRatio: 0.009, ratioPct: "0.90%", onePct: "near", investScore: 60, cashFlow: 20 }),
    ];
    const map = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(rankSaved(map, { ...DEFAULT_FILTERS, sort: "rentRatio" }, now).rows.map((r) => r.key)).toEqual(["best", "mid", "none"]);
    expect(rankSaved(map, { ...DEFAULT_FILTERS, onePctOnly: true }, now).rows.map((r) => r.key)).toEqual(["best"]);
  });
});
