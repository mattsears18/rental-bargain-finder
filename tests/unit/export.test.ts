import { describe, expect, it } from "vitest";
import { CSV_COLUMNS, csvCell, mergeInto, parseImport, sanitize, toCsv, toJson } from "../../src/lib/export";
import { MAX_HISTORY, mergeHistory, toRecord, upsert, type SavedListing, type SavedMap } from "../../src/lib/store";
import type { LandCheck, Listing } from "../../src/lib/types";

const T0 = Date.UTC(2026, 11, 1, 12);
const DAY = 86_400_000;

function rec(over: Partial<SavedListing> & { key: string }): SavedListing {
  return {
    zpid: over.key,
    address: `${over.key} Main St, Richmond, KY`,
    county: "madison",
    type: "house",
    price: 250_000,
    expected: 290_000,
    gap: 0.138,
    score: 71,
    confidence: "medium",
    reason: "14% under comps, no flood",
    lat: 37.75,
    lon: -84.29,
    url: `https://www.zillow.com/homedetails/${over.key}_zpid/`,
    stage: "full",
    final: true,
    firstSeen: T0,
    lastSeen: T0,
    priceHistory: [{ t: T0, price: 250_000 }],
    ...over,
  };
}

const land: LandCheck = {
  flood: { zone: "AE", floodway: false, sfha: true },
  soil: { name: "Maury silt loam", septic: "not limited" } as LandCheck["soil"],
  slopePct: 6.37,
  epaSites: [
    { name: "Far Site", distanceMi: 2.4, kind: "rcra" },
    { name: "Near Site", distanceMi: 0.834, kind: "npl" },
  ],
  roadFrontage: true,
  parcel: { county: "madison", id: "0123-45-678" } as LandCheck["parcel"],
  errors: [],
};

describe("saved record detail", () => {
  it("captures flood, slope, soils, EPA, frontage, parcel and the first price point", () => {
    const l: Listing = { key: "z1", zpid: "1", listPrice: 250_000, lat: 37.75, lon: -84.29, homeType: "SINGLE_FAMILY", livingAreaSqft: 1800, lotAcres: 0.5, zestimate: 262_000 };
    const r = toRecord(
      { listing: l, land, score: { score: 70, confidence: "high", gap: 0.1, expected: 280_000, reason: "x" }, stage: "full", final: true },
      T0,
    )!;
    expect(r).toMatchObject({
      floodZone: "AE", sfha: true, floodway: false, slopePct: 6.4, soil: "Maury silt loam", septic: "not limited",
      epaCount: 2, epaNearestMi: 0.83, epaNearest: "Near Site", frontage: true, parcelId: "0123-45-678",
      zestimate: 262_000, sqft: 1800, acres: 0.5, priceHistory: [{ t: T0, price: 250_000 }],
    });
  });

  it("upsert keeps detail from the land pass when a later quick record has none, and logs only price changes", () => {
    const map: SavedMap = {};
    upsert(map, rec({ key: "a", floodZone: "X", parcelId: "P1", stage: "full" }));
    upsert(map, rec({ key: "a", floodZone: undefined, parcelId: undefined, stage: "quick", lastSeen: T0 + DAY })); // same price
    expect(map.a.floodZone).toBe("X");
    expect(map.a.parcelId).toBe("P1");
    expect(map.a.priceHistory).toHaveLength(1);
    upsert(map, rec({ key: "a", price: 240_000, lastSeen: T0 + 2 * DAY, priceHistory: [{ t: T0 + 2 * DAY, price: 240_000 }] }));
    upsert(map, rec({ key: "a", price: 250_000, lastSeen: T0 + 3 * DAY, priceHistory: [{ t: T0 + 3 * DAY, price: 250_000 }] }));
    expect(map.a.priceHistory!.map((p) => p.price)).toEqual([250_000, 240_000, 250_000]);
    expect(map.a.firstSeen).toBe(T0);
  });

  it("caps price history", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ t: T0 + i * DAY, price: 100_000 + i }));
    const h = mergeHistory(many);
    expect(h).toHaveLength(MAX_HISTORY);
    expect(h[0].price).toBe(100_000);
    expect(h.at(-1)!.price).toBe(100_059);
  });
});

describe("export", () => {
  const rows = [
    rec({ key: "low", score: 40 }),
    rec({ key: "high", score: 90, floodZone: "X", sfha: false, slopePct: 3, soil: "Crider", septic: "not limited", epaCount: 0, frontage: true, parcelId: "9-9",
      priceHistory: [{ t: T0, price: 260_000 }, { t: T0 + DAY, price: 250_000 }] }),
  ];

  it("CSV has every requested column, one row per listing, best score first", () => {
    const names = CSV_COLUMNS.map((c) => c.name);
    for (const want of ["zpid", "address", "county", "type", "list_price", "expected_price", "gap_pct", "score", "confidence", "reason",
      "flood_zone", "slope_pct", "soil", "epa_sites_nearby", "road_frontage", "parcel_id", "lat", "lon", "zillow_url", "first_seen", "last_seen", "price_history"])
      expect(names).toContain(want);
    const lines = toCsv(rows).replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0].split(",")).toEqual(names);
    expect(lines[1].startsWith("high,")).toBe(true);
    expect(lines[1]).toContain("2026-12-01:260000 | 2026-12-02:250000");
  });

  it("quotes commas, quotes and newlines, and defuses spreadsheet formulas in free text", () => {
    expect(csvCell('a "b", c\nd')).toBe('"a ""b"", c\nd"');
    expect(csvCell("=HYPERLINK(\"x\")", true)).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell("-5 Elm", true)).toBe("'-5 Elm");
    expect(csvCell(-3.2)).toBe("-3.2"); // numbers are never prefixed
    expect(csvCell(undefined)).toBe("");
  });

  it("JSON round-trips through the importer with nothing lost", () => {
    const { records, rejected } = parseImport(toJson(rows));
    expect(rejected).toBe(0);
    expect(records).toHaveLength(2);
    const high = records.find((r) => r.key === "high")!;
    expect(high).toEqual(rows[1]);
  });
});

describe("import", () => {
  it("rejects non-JSON and files with no listings, in plain English", () => {
    expect(() => parseImport("key,score\n1,2")).toThrow(/not valid JSON/);
    expect(() => parseImport('{"foo":1}')).toThrow(/No listings/);
  });

  it("drops malformed records and forces links to Zillow", () => {
    const evil = { ...rec({ key: "e" }), url: "javascript:alert(1)" };
    const text = JSON.stringify({ listings: [evil, { key: "bad" }, null, { ...rec({ key: "n" }), county: "jefferson" }, rec({ key: "ok" })] });
    const { records, rejected } = parseImport(text);
    expect(records.map((r) => r.key).sort()).toEqual(["e", "ok"]);
    expect(rejected).toBe(3);
    expect(records.find((r) => r.key === "e")!.url).toBe("https://www.zillow.com/homedetails/e_zpid/");
    expect(sanitize({ ...rec({ key: "x" }), url: "https://evil.example/zillow.com/" })!.url).toMatch(/^https:\/\/www\.zillow\.com\//);
  });

  it("merges: adds new, newer wins, history unioned, firstSeen earliest, idempotent", () => {
    const map: SavedMap = {
      a: rec({ key: "a", score: 60, lastSeen: T0 + 5 * DAY, firstSeen: T0 + DAY, priceHistory: [{ t: T0 + DAY, price: 250_000 }], floodZone: undefined }),
      b: rec({ key: "b" }),
    };
    const incoming = [
      rec({ key: "a", score: 50, lastSeen: T0 + 2 * DAY, firstSeen: T0, floodZone: "X", priceHistory: [{ t: T0, price: 270_000 }, { t: T0 + 2 * DAY, price: 250_000 }] }),
      rec({ key: "c" }),
    ];
    const res = mergeInto(map, incoming);
    expect(res).toMatchObject({ added: 1, updated: 1, trimmed: 0 });
    expect(map.a.score).toBe(60); // the more recently seen record wins
    expect(map.a.floodZone).toBe("X"); // ...but fills in what it lacked
    expect(map.a.firstSeen).toBe(T0);
    expect(map.a.priceHistory!.map((p) => p.price)).toEqual([270_000, 250_000]);
    expect(Object.keys(map).sort()).toEqual(["a", "b", "c"]);
    const again = mergeInto(map, incoming);
    expect(again).toMatchObject({ added: 0, updated: 0, unchanged: 2 });
  });

  it("trims the oldest when over the size limit", () => {
    const map: SavedMap = {};
    const inc = Array.from({ length: 12 }, (_, i) => rec({ key: `k${i}`, lastSeen: T0 + i * DAY }));
    const res = mergeInto(map, inc, 10);
    expect(res.trimmed).toBe(2);
    expect(Object.keys(map)).not.toContain("k0");
    expect(Object.keys(map)).toContain("k11");
  });

  it("handles a few thousand listings quickly", () => {
    const rows = Array.from({ length: 5000 }, (_, i) => rec({ key: `s${i}`, score: i % 100 }));
    const t = Date.now();
    const csv = toCsv(rows);
    const back = parseImport(toJson(rows));
    expect(back.records).toHaveLength(5000);
    expect(csv.split("\r\n").length).toBe(5002);
    expect(Date.now() - t).toBeLessThan(5000);
  });
});
