import { describe, expect, it } from "vitest";
import {
  DEFAULT_ASSUMPTIONS,
  formatRatio,
  monthlyDebt,
  onePctBand,
  resolveRent,
  scoreInvest,
  gradeFor,
  quickRatio,
  hideSearchCard,
  normalizeAssumptions,
  unusualRentWarning,
  cashFlowDetails,
  needsHoaWarning,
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
    expect(r.maintenanceMonthly).toBeCloseTo(200, 6); // 10% maintenance + capex
    const debt = monthlyDebt(price * 0.75, 0.07, 30);
    expect(r.debtMonthly).toBeCloseTo(debt, 6);
    expect(r.cashFlow).toBeCloseTo(rent - 150 - (price * 0.005) / 12 - 160 - 160 - 200 - debt, 4);
    expect(r.investScore).toBeGreaterThanOrEqual(45);
    expect(r.investScore).toBeLessThanOrEqual(95); // 70 from the 1% ratio, plus a cash-flow adjustment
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
});

describe("investor stats", () => {
  const price = 200_000;
  const r = scoreInvest({ listPrice: price, rentZestimate: 2000, taxAnnual: 1800, livingAreaSqft: 1600 })!;

  it("computes cash needed, cash-on-cash, cap rate, GRM and price per sqft", () => {
    expect(r.downPayment).toBeCloseTo(50_000, 6);
    expect(r.closingCosts).toBeCloseTo(6_000, 6);
    expect(r.cashNeeded).toBeCloseTo(56_000, 6);
    expect(r.cashOnCash).toBeCloseTo((r.cashFlow * 12) / 56_000, 6);
    // NOI = (rent - tax - insurance - vacancy - mgmt - maintenance) * 12, before debt
    const noi = (2000 - 150 - (price * 0.005) / 12 - 160 - 160 - 200) * 12;
    expect(r.noiAnnual).toBeCloseTo(noi, 4);
    expect(r.capRate).toBeCloseTo(noi / price, 6);
    expect(r.grm).toBeCloseTo(200_000 / 24_000, 6);
    expect(r.pricePerSqft).toBeCloseTo(125, 6);
    expect(r.pricePerUnit).toBeUndefined();
  });

  it("price per unit appears only for multi-unit properties", () => {
    const m = scoreInvest({ listPrice: 400_000, unitRents: [1500, 1400], units: 2 })!;
    expect(m.pricePerUnit).toBe(200_000);
    expect(m.rent).toBe(2900);
  });

  it("max offer for 1% is rent / 0.01, and max offer for a target cash flow actually yields that cash flow", () => {
    expect(r.maxOffer1Pct).toBe(200_000);
    const target = 200;
    const at = scoreInvest({ listPrice: r.maxOfferTargetCf!, rentZestimate: 2000, taxAnnual: 1800, assumptions: { targetCashFlow: target } })!;
    expect(at.cashFlow).toBeGreaterThan(target - 1);
    expect(at.cashFlow).toBeLessThan(target + 2);
    expect(r.maxOfferTargetCf!).toBeGreaterThan(price); // this deal clears $200/mo with room to spare
    // A different target changes the answer
    const hard = scoreInvest({ listPrice: price, rentZestimate: 2000, taxAnnual: 1800, assumptions: { targetCashFlow: 600 } })!;
    expect(hard.maxOfferTargetCf!).toBeLessThan(r.maxOfferTargetCf!);
  });

  it("with no tax on the listing, tax scales with the offer price in the solve", () => {
    const x = scoreInvest({ listPrice: 150_000, rentZestimate: 1700 })!; // KY 0.9% fallback is proportional
    const at = scoreInvest({ listPrice: x.maxOfferTargetCf!, rentZestimate: 1700 })!;
    expect(at.cashFlow).toBeGreaterThan(199);
    expect(at.cashFlow).toBeLessThan(202);
  });

  it("returns no max offer when no price reaches the target", () => {
    const poor = scoreInvest({ listPrice: 300_000, rentZestimate: 150 })!; // 74% of $150 is under the $200 target at any price
    expect(poor.maxOfferTargetCf).toBeUndefined();
  });

  it("grades A-F from rent ratio and cash flow", () => {
    expect(gradeFor(95)).toBe("A");
    expect(gradeFor(75)).toBe("B");
    expect(gradeFor(60)).toBe("C");
    expect(gradeFor(45)).toBe("D");
    expect(gradeFor(10)).toBe("F");
    const great = scoreInvest({ listPrice: 100_000, rentZestimate: 1400 })!;
    const weak = scoreInvest({ listPrice: 300_000, rentZestimate: 1300 })!;
    expect(great.grade).toBe("A");
    expect(weak.grade).toBe("F");
  });

  it("quickRatio uses only price + Zillow rent (no ACS) and returns nothing without rent", () => {
    expect(quickRatio({ listPrice: 100_000, rentZestimate: 1040 })).toMatchObject({ ratioPct: "1.04%", onePct: "pass", rent: 1040 });
    expect(quickRatio({ listPrice: 100_000, rentZestimate: 900 })?.onePct).toBe("near");
    expect(quickRatio({ listPrice: 100_000, rentZestimate: 600 })?.onePct).toBe("fail");
    expect(quickRatio({ listPrice: 100_000 })).toBeUndefined();
    expect(quickRatio({ rentZestimate: 1200 })).toBeUndefined();
  });
});

describe("search-card minimum rent-ratio filter", () => {
  const on = { searchFilterOn: true, minRentRatio: 0.009, showNoRent: false };
  it("hides cards below the threshold, keeps those at or above it, and treats exact equality as visible", () => {
    expect(hideSearchCard(0.0089, on)).toBe(true);
    expect(hideSearchCard(0.009, on)).toBe(false);
    expect(hideSearchCard(0.012, on)).toBe(false);
    expect(hideSearchCard(0, on)).toBe(true);
  });

  it("hides listings with no rent estimate by default, or shows them when that setting is on", () => {
    expect(hideSearchCard(undefined, on)).toBe(true);
    expect(hideSearchCard(undefined, { ...on, showNoRent: true })).toBe(false);
    expect(hideSearchCard(Number.NaN, on)).toBe(true);
  });

  it("hides nothing when the filter is off, and missing saved settings default to on at 0.90%", () => {
    expect(hideSearchCard(0.004, { ...on, searchFilterOn: false })).toBe(false);
    expect(hideSearchCard(undefined, { ...on, searchFilterOn: false })).toBe(false);
    const d = normalizeAssumptions(undefined);
    expect(d.searchFilterOn).toBe(true);
    expect(d.minRentRatio).toBe(0.009);
    expect(d.showNoRent).toBe(false);
    expect(normalizeAssumptions({ downPaymentPct: 0.2 }).searchFilterOn).toBe(true);
    expect(normalizeAssumptions({ searchFilterOn: false, minRentRatio: 0.012, showNoRent: true })).toMatchObject({
      searchFilterOn: false, minRentRatio: 0.012, showNoRent: true,
    });
  });
});


describe("HOA dues in cash flow and max offer", () => {
  it("reduces cash flow, NOI, cap rate, cash-on-cash, and the cash-flow max offer by the HOA amount, leaving the 1% offer (gross rent) unchanged", () => {
    const input = { listPrice: 200_000, rentZestimate: 2000, taxAnnual: 1800 };
    const none = scoreInvest(input)!;
    const hoa = scoreInvest({ ...input, hoaMonthly: 150 })!;
    expect(hoa.hoaMonthly).toBe(150);
    expect(hoa.cashFlow).toBeCloseTo(none.cashFlow - 150, 6);
    expect(hoa.noiAnnual).toBeCloseTo(none.noiAnnual - 150 * 12, 6);
    expect(hoa.capRate).toBeLessThan(none.capRate);
    expect(hoa.cashOnCash!).toBeLessThan(none.cashOnCash!);
    expect(hoa.maxOffer1Pct).toBe(none.maxOffer1Pct);
    expect(hoa.maxOfferTargetCf!).toBeLessThan(none.maxOfferTargetCf!);
    const lines = cashFlowDetails(hoa, { hoaSource: "listing" });
    expect(lines.find((l) => l.label === "HOA")?.value).toBe("−$150/mo");
    expect(lines.find((l) => l.label === "HOA")?.note).toMatch(/listing/);
  });
});

describe("unusual rent warning", () => {
  it("flags the SF-style case: a high Rent Zestimate on a 1,419 sqft unit in a high-cost ZIP, used as a whole-property figure", () => {
    const w = unusualRentWarning({
      rent: 9138,
      price: 765_000,
      sqft: 1419,
      state: "CA",
      zip: "94103",
      source: "zillow",
      unitsUsed: 1,
    });
    expect(w).toMatch(/Rent looks unusual/);
    expect(w).toMatch(/whole-property/);
    expect(w).toMatch(/\$6\.44\/sqft/);
    expect(w).toMatch(/1\.19%/);
    expect(unusualRentWarning({ rent: 1500, price: 300_000, sqft: 1428, state: "KY", zip: "40503", source: "zillow", unitsUsed: 1 })).toBeUndefined();
  });
});

describe("needsHoaWarning", () => {
  it("is true for condos, townhomes, co-ops and TICs, not for single-family", () => {
    expect(needsHoaWarning("CONDO")).toBe(true);
    expect(needsHoaWarning("TOWNHOUSE")).toBe(true);
    expect(needsHoaWarning("TIC")).toBe(true);
    expect(needsHoaWarning("SINGLE_FAMILY")).toBe(false);
  });
});
