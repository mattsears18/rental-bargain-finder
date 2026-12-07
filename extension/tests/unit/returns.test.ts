import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { DEFAULT_ASSUMPTIONS } from "../../src/lib/invest";
import {
  appreciationFor,
  describeAppreciation,
  irr,
  loanBalance,
  modelReturns,
  modelScenarios,
  monthlyPayment,
  type AppreciationData,
  type ReturnInput,
  DEFAULT_DEAL_ASSUMPTIONS,
  underwrite,
} from "../../../shared/returns.js";

const root = join(__dirname, "../../..");
const data = JSON.parse(readFileSync(join(root, "shared/appreciation.json"), "utf8")) as AppreciationData;

const base: ReturnInput = {
  price: 100_000,
  rentMonthly: 1000,
  taxAnnual: 0,
  insuranceAnnual: 0,
  vacancyPct: 0,
  managementPct: 0,
  maintenancePct: 0,
  downPaymentPct: 1,
  interestRate: 0.07,
  loanYears: 30,
  closingPct: 0,
  rentGrowth: 0,
  expenseGrowth: 0,
  sellingCostPct: 0,
  holdYears: 5,
  appreciation: 0,
};

describe("amortization", () => {
  it("matches the textbook payment and balance ($200k, 6%, 30 years)", () => {
    expect(monthlyPayment(200_000, 0.06, 30)).toBeCloseTo(1199.1, 1);
    expect(loanBalance(200_000, 0.06, 30, 60)).toBeCloseTo(186_108, -2); // ~$186.1k after 5 years
    expect(loanBalance(200_000, 0.06, 30, 0)).toBeCloseTo(200_000, 6);
    expect(loanBalance(200_000, 0.06, 30, 360)).toBe(0);
    expect(monthlyPayment(120_000, 0, 10)).toBeCloseTo(1000, 6);
  });
});

describe("irr", () => {
  it("finds the rate of a known stream and handles no investment / total loss", () => {
    expect(irr([-100, 110])).toBeCloseTo(0.1, 6);
    expect(irr([-100, 0, 0, 133.1])).toBeCloseTo(0.1, 6);
    expect(irr([100, 10])).toBeNull();
    expect(irr([-100, 0, 0])).toBeLessThan(-0.9);
  });
});

describe("return model", () => {
  it("all-cash, flat rent, no growth: a 12% IRR and a 1.6x multiple on a 12% yield", () => {
    const r = modelReturns(base);
    expect(r.cashInvested).toBe(100_000);
    expect(r.years).toHaveLength(5);
    expect(r.years[0].cashFlow).toBeCloseTo(12_000, 6);
    expect(r.profit).toBeCloseTo(60_000, 4);
    expect(r.equityMultiple).toBeCloseTo(1.6, 6);
    expect(r.avgCashOnCash).toBeCloseTo(0.12, 6);
    expect(r.irr).toBeCloseTo(0.12, 5);
  });

  it("appreciation and selling costs: a no-rent flip at 5%/yr with 7% selling costs", () => {
    const r = modelReturns({ ...base, rentMonthly: 0, appreciation: 0.05, sellingCostPct: 0.07 });
    const sale = 100_000 * 1.05 ** 5;
    expect(r.exit.value).toBeCloseTo(sale, 4);
    expect(r.exit.selling).toBeCloseTo(sale * 0.07, 4);
    expect(r.exit.netProceeds).toBeCloseTo(sale * 0.93, 4);
    expect(r.irr).toBeCloseTo((sale * 0.93 / 100_000) ** (1 / 5) - 1, 5);
  });

  it("grows rent and expenses each year and keeps the debt payment fixed", () => {
    const r = modelReturns({ ...base, downPaymentPct: 0.25, closingPct: 0.03, taxAnnual: 2400, insuranceAnnual: 600, vacancyPct: 0.08, managementPct: 0.08, maintenancePct: 0.1, rentGrowth: 0.03, expenseGrowth: 0.03 });
    expect(r.years[1].rent / r.years[0].rent).toBeCloseTo(1.03, 6);
    expect(r.years[1].expenses / r.years[0].expenses).toBeCloseTo(1.03, 6); // every expense line grows at 3%
    expect(r.years[1].debt).toBeCloseTo(r.years[0].debt, 6);
    const y1 = 12_000 - (2400 + 600 + 12_000 * 0.26) - monthlyPayment(75_000, 0.07, 30) * 12;
    expect(r.years[0].cashFlow).toBeCloseTo(y1, 4);
    expect(r.cashInvested).toBeCloseTo(25_000 + 3_000, 6);
    // principal paid down is the drop in the loan balance
    expect(r.split.paydown).toBeCloseTo(75_000 - loanBalance(75_000, 0.07, 30, 60), 4);
  });

  it("profit equals cash flow + paydown + appreciation - closing - selling costs", () => {
    const r = modelReturns({ ...base, downPaymentPct: 0.25, closingPct: 0.03, taxAnnual: 1800, insuranceAnnual: 500, vacancyPct: 0.08, managementPct: 0.08, maintenancePct: 0.1, rentGrowth: 0.03, expenseGrowth: 0.03, sellingCostPct: 0.07, appreciation: 0.04 });
    const s = r.split;
    expect(s.cashFlow + s.paydown + s.appreciation - s.costs).toBeCloseTo(r.profit, 4);
    expect(r.equityMultiple).toBeCloseTo((r.profit + r.cashInvested) / r.cashInvested, 6);
  });

  it("counts instant equity when the start value (Zestimate) is above the price", () => {
    const flat = modelReturns({ ...base, rentMonthly: 0 });
    const eq = modelReturns({ ...base, rentMonthly: 0, startValue: 110_000 });
    expect(eq.instantEquity).toBe(10_000);
    expect(eq.profit - flat.profit).toBeCloseTo(10_000, 4);
    expect(eq.split.appreciation).toBeCloseTo(10_000, 4);
  });
});

describe("appreciation from ZIP data", () => {
  it("blends 10-yr and 5-yr growth, tempers toward 3.5%, nudges with the forecast, tilts with the county, and clamps", () => {
    const a = appreciationFor(data, "40475");
    const z = data.zips["40475"];
    const hist = 0.6 * z.c10! + 0.4 * z.c5!;
    const tempered = 0.5 * hist + 0.5 * 0.035;
    expect(a.hist).toBeCloseTo(hist, 8);
    expect(a.tempered).toBeCloseTo(tempered, 8);
    expect(a.nudge).toBeCloseTo(0.2 * (z.f1! - tempered), 8);
    expect(Math.abs(a.tilt)).toBeLessThanOrEqual(0.003 + 1e-12);
    expect(a.expected).toBeCloseTo(tempered + a.nudge + a.tilt, 8);
    expect(a.expected).toBeGreaterThanOrEqual(0.01);
    expect(a.expected).toBeLessThanOrEqual(0.07);
    expect(a.conservative).toBeCloseTo(a.expected - 0.02, 8);
    expect(a.optimistic).toBeCloseTo(a.expected + 0.02, 8);
    expect(a.text).toMatch(/^ZIP 40475: 10-yr \d\.\d%\/yr, 5-yr \d\.\d%\/yr, Zillow 1-yr forecast \d\.\d% → expected \d\.\d%$/);
  });

  it("every ZIP in the data lands between 2% and 6% expected, and a spike is tempered", () => {
    for (const zip of Object.keys(data.zips)) {
      const a = appreciationFor(data, zip);
      expect(a.expected).toBeGreaterThan(0.02);
      expect(a.expected).toBeLessThan(0.06);
    }
    const spiky = { ...data, zips: { "99999": { city: "X", county: "21067", zhvi: 1, c5: 0.2, c10: 0.2, f1: 0.1 } } } as AppreciationData;
    expect(appreciationFor(spiky, "99999").expected).toBeLessThanOrEqual(0.07);
  });

  it("falls back to the long-run rate for an unknown ZIP, and an override replaces the expected rate", () => {
    const u = appreciationFor(data, "99999");
    expect(u.source).toBe("default");
    expect(u.expected).toBeCloseTo(0.035, 8);
    const o = appreciationFor(data, "40475", 0.01);
    expect(o).toMatchObject({ source: "override", expected: 0.01, conservative: 0, optimistic: 0.03 });
    expect(describeAppreciation(o)).toMatch(/Your appreciation setting/);
  });
});

describe("scenarios", () => {
  it("orders conservative < expected < optimistic, and only the optimistic run starts from the Zestimate by default", () => {
    const appr = appreciationFor(data, "40475");
    const { price, ...rest } = base;
    const input = { ...rest, price, downPaymentPct: 0.25, closingPct: 0.03, taxAnnual: 1500, insuranceAnnual: 500, vacancyPct: 0.08, managementPct: 0.08, maintenancePct: 0.1, rentGrowth: 0.03, expenseGrowth: 0.03, sellingCostPct: 0.07 };
    const s = modelScenarios(input, appr, { zestimate: 120_000 });
    expect(s.conservative.irr!).toBeLessThan(s.expected.irr!);
    expect(s.expected.irr!).toBeLessThan(s.optimistic.irr!);
    expect(s.conservative.instantEquity).toBe(0);
    expect(s.expected.instantEquity).toBe(0);
    expect(s.optimistic.instantEquity).toBe(20_000);
    const all = modelScenarios(input, appr, { zestimate: 120_000, zestimateStart: "all" });
    expect(all.conservative.instantEquity).toBe(20_000);
    const off = modelScenarios(input, appr, { zestimate: 120_000, zestimateStart: "off" });
    expect(off.optimistic.instantEquity).toBe(0);
  });
});

describe("shared files stay in sync", () => {
  it("report/shared/ copies equal shared/ (run `npm run sync` in extension/ to refresh)", () => {
    for (const f of ["returns.js", "appreciation.json"]) {
      const a = readFileSync(join(root, "shared", f), "utf8");
      const b = readFileSync(join(root, "report/shared", f), "utf8");
      expect(b).toBe(a);
    }
  });
});

describe("underwrite (what the report runs)", () => {
  it("defaults match the extension's assumptions", () => {
    const ext = DEFAULT_ASSUMPTIONS as unknown as Record<string, unknown>;
    for (const [k, v] of Object.entries(DEFAULT_DEAL_ASSUMPTIONS)) expect(ext[k], k).toEqual(v);
  });

  it("returns null without price or rent, and agrees with the extension's own model on the same deal", () => {
    expect(underwrite({ price: 100_000, rent: 0, zip: "40475" }, undefined, data)).toBeNull();
    const u = underwrite({ price: 150_000, rent: 1500, zip: "40475" }, undefined, data)!;
    expect(u.appreciation.zip).toBe("40475");
    expect(u.scenarios.conservative.irr!).toBeLessThan(u.scenarios.optimistic.irr!);
    const direct = modelReturns({ ...base, price: 150_000, rentMonthly: 1500, taxAnnual: 150_000 * 0.009, insuranceAnnual: 150_000 * 0.005, vacancyPct: 0.08, managementPct: 0.08, maintenancePct: 0.1, downPaymentPct: 0.25, closingPct: 0.03, rentGrowth: 0.03, expenseGrowth: 0.03, sellingCostPct: 0.07, appreciation: u.appreciation.expected });
    expect(u.scenarios.expected.irr).toBeCloseTo(direct.irr!, 10);
  });
});

describe("HOA in the hold-period model", () => {
  it("reduces each year's cash flow by HOA grown at expenseGrowth, and lowers IRR and profit", () => {
    const none = modelReturns({ ...base, hoaMonthly: 0, expenseGrowth: 0.03 });
    const hoa = modelReturns({ ...base, hoaMonthly: 200, expenseGrowth: 0.03 });
    expect(hoa.years[0].cashFlow).toBeCloseTo(none.years[0].cashFlow - 200 * 12, 6);
    expect(hoa.years[1].cashFlow).toBeCloseTo(none.years[1].cashFlow - 200 * 12 * 1.03, 6);
    expect(hoa.profit).toBeCloseTo(none.profit - (200 * 12 * (1 + 1.03 + 1.03 ** 2 + 1.03 ** 3 + 1.03 ** 4)), 4);
    expect(hoa.irr!).toBeLessThan(none.irr!);
    const u = underwrite({ price: 150_000, rent: 1500, zip: "40475", hoaMonthly: 100 }, undefined, data)!;
    const plain = underwrite({ price: 150_000, rent: 1500, zip: "40475" }, undefined, data)!;
    expect(u.scenarios.expected.irr!).toBeLessThan(plain.scenarios.expected.irr!);
  });
});
