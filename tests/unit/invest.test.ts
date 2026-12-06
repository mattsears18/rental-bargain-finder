import { describe, expect, it } from "vitest";
import {
  DEFAULT_ASSUMPTIONS,
  formatRatio,
  monthlyDebt,
  onePctBand,
  resolveRent,
  scoreInvest,
  investSortValue,
} from "../../src/lib/invest";

describe("1% rule and ratio display", () => {
  it("formats the ratio as a visible percentage and bands pass / near / fail", () => {
    expect(formatRatio(0.0112)).toBe("1.12%");
    expect(formatRatio(0.01)).toBe("1.00%");
    expect(formatRatio(undefined)).toBe("—");
    expect(onePctBand(0.01)).toBe("pass");
    expect(onePctBand(0.00999)).toBe("near");
    expect(onePctBand(0.008)).toBe("near");
    expect(onePctBand(0.0079)).toBe("fail");
  });
});

describe("rent source", () => {
  it("prefers Zillow's rent Zestimate as a whole-property figure when the ratio is plausible", () => {
    const r = resolveRent({ listPrice: 200_000, rentZestimate: 1715 });
    expect(r).toEqual({ rent: 1715, source: "zillow", unitsUsed: 1 });
  });

  it("sums per-unit rents for a multi-family when the page lists them", () => {
    const r = resolveRent({ listPrice: 260_000, unitRents: [1100, 1050], units: 2 });
    expect(r).toMatchObject({ rent: 2150, source: "zillow-per-unit", unitsUsed: 2 });
  });

  it("treats a tiny rent Zestimate on a multi-family as per-unit and multiplies", () => {
    // $1,565 on $849k is 0.18% — not a whole-building rent.
    const r = resolveRent({ listPrice: 849_000, rentZestimate: 1565, units: 4 });
    expect(r).toEqual({ rent: 1565 * 4, source: "zillow-per-unit", unitsUsed: 4 });
    const whole = resolveRent({ listPrice: 420_000, rentZestimate: 2138, units: 2 });
    expect(whole?.source).toBe("zillow"); // 0.51% is low but not clearly one unit
    expect(whole?.rent).toBe(2138);
  });

  it("falls back to ACS median gross rent, times units for a multi-family", () => {
    expect(resolveRent({ listPrice: 200_000, acsRent: 1200 })).toEqual({ rent: 1200, source: "acs", unitsUsed: 1 });
    expect(resolveRent({ listPrice: 260_000, acsRent: 1100, units: 2 })).toEqual({ rent: 2200, source: "acs-per-unit", unitsUsed: 2 });
    expect(resolveRent({ listPrice: 200_000 })).toBeUndefined();
  });
});

describe("cash flow and investment score", () => {
  it("uses the default 25% down / 30-year / 7% loan and the listed expense rates", () => {
    const price = 200_000;
    const rent = 2000; // exactly 1%
    const r = scoreInvest({ listPrice: price, rentZestimate: rent, taxAnnual: 1800 })!;
    expect(r.ratioPct).toBe("1.00%");
    expect(r.onePct).toBe("pass");
    expect(r.grossYield).toBeCloseTo(0.12, 5);
    expect(r.rentSourceLabel).toMatch(/Zillow/);
    expect(r.taxMonthly).toBeCloseTo(150, 6);
    expect(r.insuranceMonthly).toBeCloseTo((price * 0.005) / 12, 6);
    expect(r.vacancyMonthly).toBeCloseTo(160, 6);
    expect(r.managementMonthly).toBeCloseTo(160, 6);
    expect(r.maintenanceMonthly).toBeCloseTo(100, 6);
    const debt = monthlyDebt(price * 0.75, 0.07, 30);
    expect(r.debtMonthly).toBeCloseTo(debt, 6);
    expect(r.cashFlow).toBeCloseTo(rent - 150 - (price * 0.005) / 12 - 160 - 160 - 100 - debt, 4);
    expect(r.investScore).toBeGreaterThanOrEqual(60);
    expect(r.investScore).toBeLessThanOrEqual(95); // 70 from the 1% ratio, plus cash-flow adjustment
  });

  it("uses the KY 0.9% tax fallback and propertyTaxRate percentages (0.84 = 0.84%)", () => {
    const a = scoreInvest({ listPrice: 200_000, rentZestimate: 1800 })!;
    expect(a.taxMonthly).toBeCloseTo((200_000 * 0.009) / 12, 6);
    const b = scoreInvest({ listPrice: 200_000, rentZestimate: 1800, propertyTaxRate: 0.84, taxAssessedValue: 125_000 })!;
    expect(b.taxMonthly).toBeCloseTo((125_000 * 0.0084) / 12, 6);
  });

  it("scores a strong 1.2% ratio higher than a failing 0.5%, and ignores missing rent", () => {
    const hi = scoreInvest({ listPrice: 200_000, rentZestimate: 2400 })!;
    const lo = scoreInvest({ listPrice: 200_000, rentZestimate: 1000 })!;
    expect(hi.onePct).toBe("pass");
    expect(lo.onePct).toBe("fail");
    expect(hi.investScore).toBeGreaterThan(lo.investScore);
    expect(scoreInvest({ listPrice: 200_000 })).toBeUndefined();
  });

  it("sorts listings without a rent estimate last", () => {
    const rows = [
      { score: 90, rentRatio: undefined, investScore: undefined, cashFlow: undefined },
      { score: 40, rentRatio: 0.0112, investScore: 80, cashFlow: 100 },
      { score: 70, rentRatio: 0.006, investScore: 30, cashFlow: -200 },
    ];
    const order = (sort: "rentRatio" | "invest" | "cashFlow") =>
      [...rows].sort((a, b) => {
        const av = investSortValue(sort, a);
        const bv = investSortValue(sort, b);
        if (av == null && bv == null) return 0;
        if (av == null) return 1;
        if (bv == null) return -1;
        return bv - av;
      });
    expect(order("rentRatio").map((r) => r.score)).toEqual([40, 70, 90]);
    expect(order("invest").map((r) => r.score)).toEqual([40, 70, 90]);
    expect(order("cashFlow").map((r) => r.score)).toEqual([40, 70, 90]);
  });
});
