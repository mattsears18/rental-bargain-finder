import { describe, expect, it } from "vitest";
import { analyzeProperty, floodLine, floodOrPending, riskRows, signalRows } from "../../src/lib/property";

describe("flood line", () => {
  it("always reads Zone X, minimal / Zone AE, high risk / floodway", () => {
    expect(floodLine({ zone: "X", floodway: false, sfha: false })).toEqual({ text: "Zone X, minimal", tone: "ok" });
    expect(floodLine({ zone: "AE", floodway: false, sfha: true })).toEqual({ text: "Zone AE, high risk", tone: "bad" });
    expect(floodLine({ zone: "AE", floodway: true, sfha: true })?.text).toBe("Zone AE, floodway, high risk");
    expect(floodLine({ zone: "X", subtype: "0.2 PCT ANNUAL CHANCE FLOOD HAZARD", floodway: false, sfha: false })?.tone).toBe("warn");
    expect(floodLine(undefined)).toBeUndefined();
  });
});

describe("deal risks", () => {
  it("lists flood (always), slope and EPA sites, and no soil/septic row", () => {
    const rows = riskRows({ errors: [], flood: { zone: "X", floodway: false, sfha: false }, slopePct: 18, epaSites: [{ distanceMi: 0.4, kind: "npl", name: "Old Plant" }] }, false, false);
    expect(rows.map((r) => r.id)).toEqual(["flood", "slope", "epa"]);
    expect(rows.find((r) => r.id === "slope")?.tone).toBe("warn");
    expect(rows.find((r) => r.id === "epa")).toMatchObject({ tone: "bad" });
    expect(JSON.stringify(rows)).not.toMatch(/septic|soil/i);
  });
  it("shows flood as checking while the lookup runs and as no-data when it finishes empty", () => {
    expect(riskRows(undefined, true, true)[0].text).toBe("checking…");
    expect(riskRows({ errors: [], epaSites: [], unavailable: ["flood zone"] }, false, false)[0].tone).toBe("muted");
  });
});

describe("price signals", () => {
  it("reports price cuts, days on market and list vs Zestimate", () => {
    const rows = signalRows({ key: "k", listPrice: 180_000, zestimate: 200_000, daysOnMarket: 120, originalList: 200_000, priceCuts: [{ amount: 10_000 }, { amount: 10_000 }] });
    const by = Object.fromEntries(rows.map((r) => [r.id, r.text]));
    expect(by.cuts).toMatch(/2 cuts, \$20,000 total \(10% off the original \$200,000\)/);
    expect(by.dom).toMatch(/120 \(stale/);
    expect(by.zest).toMatch(/10% below the Zestimate/);
  });
});

describe("analyzeProperty", () => {
  it("combines rent ratio, flood and signals for one property, using the ACS rent only as a fallback", () => {
    const st = { listing: { key: "k", listPrice: 150_000 }, land: { errors: [], epaSites: [], acsRent: 1100, flood: { zone: "X", floodway: false, sfha: false } }, landState: "done" as const, slopeState: "done" as const, updatedAt: 0 };
    const v = analyzeProperty(st, undefined);
    expect(v.invest?.rentSource).toBe("acs");
    expect(v.invest?.confidence).toBe("low");
    expect(v.flood.text).toBe("Zone X, minimal");
    const z = analyzeProperty({ ...st, listing: { ...st.listing, rentZestimate: 1500 } }, undefined);
    expect(z.invest?.rentSource).toBe("zillow");
    expect(z.invest?.ratioPct).toBe("1.00%");
  });
});

describe("hold-period returns", () => {
  const st = (over: object = {}) => ({
    listing: { key: "k", listPrice: 150_000, rentZestimate: 1500, zip: "40475", zestimate: 165_000, ...over },
    land: { errors: [], epaSites: [] },
    landState: "done" as const,
    slopeState: "done" as const,
    updatedAt: 0,
  });

  it("models three scenarios from rent, ZIP appreciation and the shared assumptions", () => {
    const v = analyzeProperty(st(), undefined);
    const r = v.returns!;
    expect(r.holdYears).toBe(5);
    expect(r.appreciation.source).toBe("zip");
    expect(r.appreciation.zip).toBe("40475");
    expect(r.purchasePrice).toBe(150_000);
    expect(r.scenarios.conservative.irr!).toBeLessThan(r.scenarios.expected.irr!);
    expect(r.scenarios.expected.irr!).toBeLessThan(r.scenarios.optimistic.irr!);
    expect(r.scenarios.optimistic.instantEquity).toBe(15_000); // Zestimate start only in the optimistic case
    expect(r.scenarios.expected.instantEquity).toBe(0);
    expect(r.scenarios.expected.years).toHaveLength(5);
  });

  it("an offer price and a per-property appreciation override change the model, and no rent means no returns", () => {
    const base = analyzeProperty(st(), undefined).returns!;
    const offer = analyzeProperty(st(), undefined, { offer: 120_000, appreciation: 0.01 }).returns!;
    expect(offer.offerSet).toBe(true);
    expect(offer.purchasePrice).toBe(120_000);
    expect(offer.appreciation).toMatchObject({ source: "override", expected: 0.01 });
    expect(offer.scenarios.expected.cashInvested).toBeLessThan(base.scenarios.expected.cashInvested);
    expect(analyzeProperty(st({ rentZestimate: undefined }), undefined).returns).toBeUndefined();
  });

  it("reads the ZIP from the address when the listing has no zip field, and honors the global override", () => {
    const v = analyzeProperty(st({ zip: undefined, address: "1 Main St, Lexington, KY 40503" }), { appreciationOverride: 0.05 });
    expect(v.returns!.appreciation).toMatchObject({ source: "override", expected: 0.05 });
    const z = analyzeProperty(st({ zip: undefined, address: "1 Main St, Lexington, KY 40503" }), undefined);
    expect(z.returns!.appreciation.zip).toBe("40503");
  });
});


describe("flood status and HOA", () => {
  it("says checking… only while the lookup is in flight, then unavailable on error or after 30s", () => {
    expect(floodOrPending(undefined, true, { pendingSince: Date.now(), now: Date.now() }).text).toBe("checking…");
    expect(floodOrPending(undefined, true, { pendingSince: 0, now: 31_000 }).text).toBe("unavailable");
    expect(floodOrPending({ errors: ["flood: timed out"], epaSites: [], unavailable: ["flood zone"] }, false).text).toBe("unavailable");
  });

  it("uses listing or override HOA in cash flow and marks condos without a figure as unknown", () => {
    const st = {
      listing: { key: "k", listPrice: 200_000, rentZestimate: 1800, homeType: "CONDO" },
      land: { errors: [], epaSites: [] },
      landState: "done" as const,
      slopeState: "done" as const,
      updatedAt: 0,
    };
    const missing = analyzeProperty(st, undefined);
    expect(missing.hoaUnknown).toBe(true);
    expect(missing.hoaMonthly).toBe(0);
    const listed = analyzeProperty({ ...st, listing: { ...st.listing, hoaMonthly: 817 } }, undefined);
    expect(listed.hoaUnknown).toBe(false);
    expect(listed.invest!.hoaMonthly).toBe(817);
    expect(listed.invest!.cashFlow).toBeCloseTo(missing.invest!.cashFlow - 817, 6);
    const ov = analyzeProperty({ ...st, listing: { ...st.listing, hoaMonthly: 817 } }, undefined, { hoa: 0 });
    expect(ov.hoaSource).toBe("override");
    expect(ov.invest!.hoaMonthly).toBe(0);
  });
});
