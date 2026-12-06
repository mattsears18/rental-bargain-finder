import { describe, expect, it } from "vitest";
import { analyzeProperty, floodLine, riskRows, signalRows } from "../../src/lib/property";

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
