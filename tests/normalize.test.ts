import { describe, expect, it } from "vitest";
import { dedupeById, normalizeListing, priceRun, zillowUrlFor } from "../src/normalize";
import { NOW, rc } from "./helpers";
import fixtures from "../fixtures/rentcast-sale-listings.json";

describe("normalizeListing", () => {
  it("maps the documented RentCast fields onto the engine's Listing", () => {
    const r = normalizeListing(rc({ lotSize: 43560, propertyType: "Single Family" }), NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const l = r.value.listing;
    expect(l.key).toBe("rc:100-Test-St,-Lexington,-KY-40502");
    expect(l.listPrice).toBe(300000);
    expect(l.livingAreaSqft).toBe(1800);
    expect(l.lotAcres).toBeCloseTo(1, 5);
    expect(l.propertyClass).toBe("R");
    expect(l.lat).toBe(38.0211);
    expect(l.daysOnMarket).toBe(35);
    expect(l.status).toBe("FOR_SALE");
    expect(r.value.meta.mlsNumber).toBe("1234567");
  });

  it.each([
    ["Land", "land"],
    ["Multi-Family", "M"],
    ["Condo", "R"],
    ["Townhouse", "R"],
    ["Manufactured", "R"],
  ])("maps propertyType %s to class %s", (type, cls) => {
    const r = normalizeListing(rc({ propertyType: type, squareFootage: type === "Land" ? undefined : 1000 }), NOW);
    expect(r.ok && r.value.listing.propertyClass).toBe(cls);
  });

  it("drops inactive, unpriced and unlocatable records with a reason", () => {
    expect(normalizeListing(rc({ status: "Inactive" }), NOW)).toEqual({ ok: false, reason: "not-active" });
    expect(normalizeListing(rc({ price: undefined }), NOW)).toEqual({ ok: false, reason: "no-price" });
    expect(normalizeListing(rc({ price: 0 }), NOW)).toEqual({ ok: false, reason: "no-price" });
    expect(normalizeListing(rc({ latitude: undefined }), NOW)).toEqual({ ok: false, reason: "no-coordinates" });
    expect(normalizeListing(rc({ id: "" }), NOW)).toEqual({ ok: false, reason: "no-id" });
  });

  it("derives days on market from listedDate when the field is absent", () => {
    const r = normalizeListing(rc({ daysOnMarket: undefined, listedDate: "2026-11-26T00:00:00.000Z" }), NOW);
    expect(r.ok && r.value.listing.daysOnMarket).toBe(10);
  });

  it("finds price cuts only inside the current listing run", () => {
    const listing = rc({
      price: 270000,
      listedDate: "2026-10-01T00:00:00.000Z",
      history: {
        "2025-05-01": { event: "Sale Listing", price: 500000 }, // an earlier listing of the same house: not a cut
        "2026-10-01": { event: "Sale Listing", price: 300000 },
        "2026-11-10": { event: "Sale Listing", price: 285000 },
      },
    });
    const run = priceRun(listing);
    expect(run.map((r) => r.price)).toEqual([300000, 285000, 270000]);
    const n = normalizeListing(listing, NOW);
    expect(n.ok && n.value.listing.originalList).toBe(300000);
    expect(n.ok && n.value.listing.priceCuts?.map((c) => c.amount)).toEqual([15000, 15000]);
  });

  it("reports no cuts for a listing whose price never fell", () => {
    const n = normalizeListing(rc(), NOW);
    expect(n.ok && n.value.listing.priceCuts).toBeUndefined();
  });

  it("builds a Zillow address-lookup link", () => {
    expect(zillowUrlFor("3821 Hargis St, Austin, TX 78723")).toBe("https://www.zillow.com/homes/3821-Hargis-St,-Austin,-TX-78723_rb/");
    expect(zillowUrlFor("12 Oak Ave #4, Lexington, KY 40502")).toBe("https://www.zillow.com/homes/12-Oak-Ave-4,-Lexington,-KY-40502_rb/");
    expect(zillowUrlFor(undefined)).toBeUndefined();
  });
});

describe("dedupeById", () => {
  it("keeps one record per RentCast id (overlapping circles) and prefers the most recently seen", () => {
    const a = rc({ lastSeenDate: "2026-12-04T00:00:00.000Z", price: 300000 });
    const b = rc({ lastSeenDate: "2026-12-05T00:00:00.000Z", price: 295000 });
    const c = rc({ id: "other" });
    const { unique, duplicates } = dedupeById([a, c, b]);
    expect(duplicates).toBe(1);
    expect(unique).toHaveLength(2);
    expect(unique.find((u) => u.id === a.id)?.price).toBe(295000);
  });
});

describe("synthetic fixture file", () => {
  it("is schema-shaped: every record has the documented core fields", () => {
    for (const r of fixtures as unknown as typeof rc extends (...a: never[]) => infer R ? R[] : never) {
      expect(typeof r.id).toBe("string");
      expect(r.state).toBe("KY");
      expect(["Active", "Inactive"]).toContain(r.status);
    }
  });
});
