import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  DEFAULT_FILTERS,
  citiesIn,
  classifyType,
  domNow,
  matchesFilters,
  normalizeFilters,
  rankSaved,
  zipList,
  type Filters,
  type SavedListing,
} from "../../src/lib/store";
import { dozDays, filtersFromZillowUrl } from "../../src/lib/zillow-filters";

const NOW = Date.UTC(2026, 11, 6, 12);
function rec(key: string, over: Partial<SavedListing> = {}): SavedListing {
  return {
    key, zpid: key, address: `1 ${key} St, Lexington, KY 40503`, county: "fayette", type: "house", price: 300_000, expected: 330_000,
    gap: 0.09, score: 60, confidence: "medium", reason: "r", url: `https://www.zillow.com/homedetails/${key}_zpid/`,
    stage: "full", final: true, firstSeen: NOW - DAY_MS, lastSeen: NOW, city: "Lexington", zip: "40503", homeType: "SINGLE_FAMILY",
    beds: 3, baths: 2, sqft: 1800, acres: 0.4, dom: 10, ...over,
  };
}
const f = (over: Partial<Filters> = {}): Filters => ({ ...DEFAULT_FILTERS, ...over });
const ids = (rows: SavedListing[], over: Partial<Filters>) => rankSaved(rows, f(over), NOW).rows.map((r) => r.key).sort();

const data = [
  rec("house1"),
  rec("house5", { beds: 5, baths: 3.5, price: 520_000, acres: 1.2, dom: 45, zip: "40509", score: 70 }),
  rec("town", { type: "townhome", homeType: "TOWNHOUSE", beds: 2, baths: 1.5, acres: undefined, price: 200_000, dom: 3 }),
  rec("condo", { type: "condo", homeType: "CONDO", beds: 1, baths: 1, acres: undefined, price: 120_000 }),
  rec("multi", { type: "multi", homeType: "MULTI_FAMILY", beds: 6, baths: 4, price: 410_000, county: "madison", city: "Richmond", zip: "40475", address: "9 Multi Ave, Richmond, KY 40475" }),
  rec("lot", { type: "land", homeType: "LOT", beds: undefined, baths: undefined, sqft: undefined, acres: 5, price: 80_000, county: "madison", city: "Richmond", zip: "40475", dom: 200 }),
  rec("manu", { type: "manufactured", homeType: "MANUFACTURED", beds: 3, baths: 2, acres: 2.5, price: 90_000, county: "madison", city: "Berea", zip: "40403", dom: 20 }),
];

describe("Top scored filters run over the whole saved dataset", () => {
  it("no filters: every saved listing, ranked", () => {
    expect(ids(data, {})).toEqual([...data.map((r) => r.key)].sort());
    expect(rankSaved(data, f(), NOW).rows[0].key).toBe("house5");
  });

  it("property type: any subset of house / townhome / condo / multi-family / land / manufactured", () => {
    expect(ids(data, { types: ["house"] })).toEqual(["house1", "house5"]);
    expect(ids(data, { types: ["townhome", "condo"] })).toEqual(["condo", "town"]);
    expect(ids(data, { types: ["multi", "land", "manufactured"] })).toEqual(["lot", "manu", "multi"]);
  });

  it("location: county, city (case/punctuation-insensitive) and ZIP list", () => {
    expect(ids(data, { county: "madison" })).toEqual(["lot", "manu", "multi"]);
    expect(ids(data, { city: "  richmond " })).toEqual(["lot", "multi"]);
    expect(ids(data, { zip: "40509" })).toEqual(["house5"]);
    expect(ids(data, { zip: "40509, 40403;40475" })).toEqual(["house5", "lot", "manu", "multi"]);
    expect(ids(data, { zip: "40475-1234" })).toEqual(["lot", "multi"]);
    expect(ids(data, { city: "Lexington", county: "madison" })).toEqual([]);
  });

  it("falls back to the address for records saved before city/ZIP were stored", () => {
    const old = rec("old", { city: undefined, zip: undefined, address: "5 Elm St, Berea, KY 40403" });
    expect(ids([old], { city: "Berea" })).toEqual(["old"]);
    expect(ids([old], { zip: "40403" })).toEqual(["old"]);
  });

  it("price, beds, baths, lot size and days on Zillow", () => {
    expect(ids(data, { minPrice: 200_000, maxPrice: 420_000 })).toEqual(["house1", "multi", "town"]);
    expect(ids(data, { minBeds: 3 })).toEqual(["house1", "house5", "manu", "multi"]);
    expect(ids(data, { minBaths: 2 })).toEqual(["house1", "house5", "manu", "multi"]);
    expect(ids(data, { minBaths: 1.5 })).toContain("town");
    expect(ids(data, { minLot: 1 })).toEqual(["house5", "lot", "manu"]);
    expect(ids(data, { maxLot: 0.5 })).toEqual(["house1", "multi"]); // the townhome and condo have no lot size on record, so a lot bound excludes them
    expect(ids(data, { minLot: 1, maxLot: 3 })).toEqual(["house5", "manu"]);
    expect(ids(data, { maxDom: 14 })).toEqual(["condo", "house1", "multi", "town"]);
  });

  it("a bound on a field the record lacks excludes it (like Zillow); no bound keeps it", () => {
    expect(ids(data, { minBeds: 1 })).not.toContain("lot");
    expect(ids(data, {})).toContain("lot");
  });

  it("days on Zillow keeps counting after the listing was last seen", () => {
    const r = rec("aging", { dom: 10, lastSeen: NOW - 5 * DAY_MS });
    expect(domNow(r, NOW)).toBe(15);
    expect(matchesFilters(r, f({ maxDom: 14 }), NOW)).toBe(false);
    expect(matchesFilters(r, f({ maxDom: 15 }), NOW)).toBe(true);
  });

  it("combines every filter", () => {
    expect(ids(data, { county: "madison", types: ["manufactured"], minBeds: 3, minBaths: 2, minLot: 2, maxLot: 3, maxDom: 30, maxPrice: 100_000, zip: "40403", city: "Berea" })).toEqual(["manu"]);
  });

  it("is independent of what Zillow is showing: 3,000 saved listings are all searched", () => {
    const big = Array.from({ length: 3000 }, (_, i) => rec(`b${i}`, { score: i % 100, zip: i === 2999 ? "40999" : "40503" }));
    expect(rankSaved(big, f({ zip: "40999" }), NOW).rows.map((r) => r.key)).toEqual(["b2999"]);
    expect(rankSaved(big, f(), NOW).rows).toHaveLength(3000);
  });

  it("zips parse sloppy input; classifyType separates townhomes from condos", () => {
    expect(zipList(" 40503 ,40475-1234 abc 123")).toEqual(["40503", "40475"]);
    expect(classifyType("TOWNHOUSE")).toBe("townhome");
    expect(classifyType("CONDO")).toBe("condo");
    expect(classifyType("APARTMENT")).toBe("condo");
  });

  it("cities for the suggestion list, most common first", () => {
    expect(citiesIn(data).slice(0, 2)).toEqual(["Lexington", "Richmond"]);
  });
});

describe("saved filter state", () => {
  it("round-trips through JSON", () => {
    const state = f({ county: "madison", types: ["land", "house"], city: "Richmond", zip: "40475", minPrice: 1, maxPrice: 9, minBeds: 2, minBaths: 1.5, minLot: 0.5, maxLot: 5, maxDom: 30, showStale: true });
    expect(normalizeFilters(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });
  it("upgrades the first release's single `type` and survives junk", () => {
    expect(normalizeFilters({ county: "fayette", type: "land", minPrice: 5, showStale: true })).toMatchObject({ county: "fayette", types: ["land"], minPrice: 5, showStale: true });
    expect(normalizeFilters({ type: "all" }).types).toEqual([]);
    expect(normalizeFilters({ types: ["house", "spaceship"], minBeds: "x", maxDom: -3, county: 7 })).toEqual({ ...DEFAULT_FILTERS, types: ["house"] });
    expect(normalizeFilters(null)).toEqual(DEFAULT_FILTERS);
  });
});

const sq = (state: object, path = "/lexington-ky/") => `https://www.zillow.com${path}?searchQueryState=${encodeURIComponent(JSON.stringify(state))}`;

describe("Match Zillow filters: reading a search URL", () => {
  it("copies price, beds, baths, lot (sqft → acres), days on Zillow, types and the city", () => {
    const m = filtersFromZillowUrl(
      sq({
        usersSearchTerm: "Richmond, KY",
        filterState: {
          price: { min: 150000, max: 400000 }, beds: { min: 3 }, baths: { min: 2 }, lotSize: { min: 43560, max: 217800 }, doz: { value: "30" },
          sf: { value: true }, tow: { value: false }, condo: { value: false }, mf: { value: false }, manu: { value: false }, apa: { value: false },
        },
      }),
    )!;
    expect(m.filters).toEqual({
      county: "all", types: ["house", "land"], city: "Richmond", zip: "", minPrice: 150000, maxPrice: 400000,
      minBeds: 3, minBaths: 2, minLot: 1, maxLot: 5, maxDom: 30,
    });
    expect(m.copied.join(" ")).toMatch(/city Richmond.*price.*3\+ beds.*2\+ baths.*lot 1 to 5 acres.*30 days.*types/);
  });

  it("ZIP and county search terms; all-types-on means no type filter", () => {
    expect(filtersFromZillowUrl(sq({ usersSearchTerm: "40503", filterState: { sf: { value: true } } }))!.filters).toMatchObject({ zip: "40503", city: "", types: [] });
    expect(filtersFromZillowUrl(sq({ usersSearchTerm: "Madison County, KY", filterState: {} }))!.filters).toMatchObject({ county: "madison", city: "" });
  });

  it("falls back to the URL path when there is no search state, and resets everything else", () => {
    expect(filtersFromZillowUrl("https://www.zillow.com/lexington-ky/")!.filters).toMatchObject({ city: "Lexington", types: [] });
    expect(filtersFromZillowUrl("https://www.zillow.com/40475/")!.filters.zip).toBe("40475");
    expect(filtersFromZillowUrl("https://www.zillow.com/fayette-county-ky/")!.filters.county).toBe("fayette");
    expect(filtersFromZillowUrl("https://www.zillow.com/berea-ky/?searchQueryState=%7B%22filterState%22%3A%7B%22beds%22%3A%7B%22min%22%3A2%7D%7D%7D")!.filters).toMatchObject({ city: "Berea", minBeds: 2 });
  });

  it("accepts a double-encoded state and ignores malformed JSON", () => {
    const double = `https://www.zillow.com/lexington-ky/?searchQueryState=${encodeURIComponent(encodeURIComponent(JSON.stringify({ filterState: { price: { max: 500000 } } })))}`;
    expect(filtersFromZillowUrl(double)!.filters.maxPrice).toBe(500000);
    expect(filtersFromZillowUrl("https://www.zillow.com/lexington-ky/?searchQueryState=%7Bnope")!.filters.city).toBe("Lexington");
  });

  it("says what it could not copy: other states or map areas", () => {
    const m = filtersFromZillowUrl(sq({ usersSearchTerm: "Louisville, OH", filterState: { rs: { value: true } } }, "/homes/for_sale/"))!;
    expect(m.filters.city).toBe("");
    expect(m.ignored.join(" ")).toMatch(/not a city, ZIP or county/);
    expect(m.ignored.join(" ")).toMatch(/recently sold/);
  });

  it("returns nothing for a listing page, another site, or no URL", () => {
    expect(filtersFromZillowUrl("https://www.zillow.com/homedetails/107-Loch-Lomond-Dr-Lexington-KY-40517/77552046_zpid/")).toBeUndefined();
    expect(filtersFromZillowUrl("https://example.com/lexington-ky/")).toBeUndefined();
    expect(filtersFromZillowUrl("https://www.zillow.com.evil.example/lexington-ky/")).toBeUndefined();
    expect(filtersFromZillowUrl(undefined)).toBeUndefined();
    expect(filtersFromZillowUrl("not a url")).toBeUndefined();
  });

  it("days-on-Zillow dropdown values", () => {
    expect([dozDays("1"), dozDays("7"), dozDays("90"), dozDays("6m"), dozDays("12m"), dozDays("36m"), dozDays("x")]).toEqual([1, 7, 90, 180, 360, 1080, undefined]);
  });
});
