import { describe, expect, it } from "vitest";
import { compsEstimate, filterComps, scoreListing } from "../../src/lib/score";
import type { Comp, ScoreInput } from "../../src/lib/types";

const now = new Date("2026-12-05T12:00:00-05:00");

function comp(partial: Partial<Comp> & { price: number }): Comp {
  return { source: "fayette-pva", distanceMi: 0.4, date: "2026-06-01", ...partial };
}

describe("filterComps", () => {
  it("drops multiple-property deeds, far sales, and stale sales", () => {
    const kept = filterComps(
      [
        comp({ price: 100, multipleProperties: true }),
        comp({ price: 200, distanceMi: 1.2 }),
        comp({ price: 300, date: "2024-01-01" }),
        comp({ price: 400, propertyClass: "C" }),
        comp({ price: 500, propertyClass: "R" }),
      ],
      { propertyClass: "R", now },
    );
    expect(kept.map((c) => c.price)).toEqual([500]);
  });
});

describe("compsEstimate", () => {
  it("uses median price when living area is unknown", () => {
    const est = compsEstimate(
      [comp({ price: 100 }), comp({ price: 200 }), comp({ price: 600 })],
      {},
    );
    expect(est).toEqual({ value: 200, n: 3, unit: "price" });
  });
  it("uses median $/sqft when the subject and comps have living area", () => {
    const est = compsEstimate(
      [
        comp({ price: 200_000, sqft: 1000 }),
        comp({ price: 300_000, sqft: 1000 }),
        comp({ price: 400_000, sqft: 1000 }),
      ],
      { livingAreaSqft: 2000 },
    );
    expect(est?.unit).toBe("perSqft");
    expect(est?.value).toBe(600_000);
  });
});

describe("scoreListing — worked EXAMPLE from the spec (not real data)", () => {
  const input: ScoreInput = {
    listPrice: 285_000,
    livingAreaSqft: 1800,
    zestimate: 310_000,
    // Six comps at $175/sqft → $315,000 for 1,800 sqft
    comps: Array.from({ length: 6 }, (_, i) =>
      comp({ price: 315_000, sqft: 1800, distanceMi: 0.3, date: "2026-08-01" }),
    ),
    acsMedian: 301_600,
    fhfaFactor: 1,
    flood: { zone: "X", subtype: "AREA OF MINIMAL FLOOD HAZARD", floodway: false, sfha: false },
    slopePct: 4,
    septic: "not limited",
    epaSites: [],
    roadFrontage: true,
    daysOnMarket: 62,
    areaMedianDom: 28,
    priceCuts: [{ amount: 10_000 }, { amount: 8_000 }],
    originalList: 303_000, // 6% of original in cuts: (18000/303000) ≈ 5.9%
  };

  it("matches the documented arithmetic: expected $310,820, score 81, high confidence", () => {
    const result = scoreListing(input, now);
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(Math.round(result.expected)).toBe(310_820);
    expect(result.gap).toBeCloseTo((310_820 - 285_000) / 310_820, 5);
    expect(Math.round(result.parts.base)).toBe(67);
    expect(result.parts.bonuses.find((b) => b.id === "dom")?.points).toBe(8);
    expect(result.parts.bonuses.find((b) => b.id === "cuts")?.points).toBe(6);
    expect(result.parts.penalties).toEqual([]);
    expect(result.score).toBe(81);
    expect(result.confidence).toBe("high");
    expect(result.reason).toMatch(/8% under comps/);
    expect(result.reason).toMatch(/2 price cuts/);
    expect(result.reason).toMatch(/long DOM/);
    expect(result.badge).toMatch(/^81 ·/);
    expect(result.badge).toMatch(/out of flood zone/);
  });
});

describe("scoreListing — weights and penalties", () => {
  it("renormalizes when only a zestimate and baseline are present", () => {
    const result = scoreListing(
      {
        listPrice: 200_000,
        zestimate: 250_000,
        comps: [],
        acsMedian: 200_000,
        fhfaFactor: 1,
      },
      now,
    );
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    // 0.60 * 250000 + 0.40 * 200000 = 230000; gap = 30000/230000 ≈ 13.0%; base ≈ 76
    expect(result.expected).toBe(230_000);
    expect(result.confidence).toBe("medium");
    expect(result.score).toBe(Math.round(50 + 200 * (30_000 / 230_000)));
  });

  it("applies floodway, steep slope, septic, and no-frontage penalties and clamps at 0", () => {
    const result = scoreListing(
      {
        listPrice: 400_000,
        zestimate: 400_000,
        comps: [],
        flood: { zone: "AE", subtype: "FLOODWAY", floodway: true, sfha: true },
        slopePct: 18,
        septic: "very limited",
        roadFrontage: false,
      },
      now,
    );
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    const pts = result.parts.penalties.reduce((s, p) => s + p.points, 0);
    expect(pts).toBe(-25 + -12 + -15 + -12);
    expect(result.score).toBe(0);
  });

  it("gives low confidence for thin land comps", () => {
    const result = scoreListing(
      {
        listPrice: 100_000,
        lotAcres: 8,
        propertyClass: "land",
        zestimate: 120_000,
        comps: [comp({ price: 110_000, acres: 8, reportType: "land", propertyClass: "land" })],
      },
      now,
    );
    expect("error" in result).toBe(false);
    if ("error" in result) return;
    expect(result.confidence).toBe("low");
  });
});

describe("size-blind comps guard", () => {
  it("keeps a plain median within 30% of the Zestimate and caps confidence at medium", () => {
    const comps = Array.from({ length: 8 }, (_, i) => ({ price: 400_000 + i * 1000, distanceMi: 0.5, date: "2026-10-01", source: "fayette-pva" as const, propertyClass: "R" }));
    const r = scoreListing({ listPrice: 135_000, livingAreaSqft: 1000, zestimate: 150_000, comps }, new Date("2026-12-05")) as import("../../src/lib/types").BargainScore;
    // Without the guard expected would be ~0.65*403k + 0.35*150k = 314k (gap 57%, score 100).
    expect(r.parts.expected.comps!.value).toBeCloseTo(195_000, 0);
    expect(r.parts.expected.comps!.sizeBlind).toBe(true);
    expect(r.confidence).toBe("medium");
    expect(r.score).toBeLessThan(100);
  });
});
