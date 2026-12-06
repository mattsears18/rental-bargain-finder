/**
 * Rental / investment scoring, independent of the Bargain (buy-under-expected-price) score.
 *
 * Rent comes from Zillow's rent Zestimate when the page has one, otherwise ACS median gross rent
 * for the tract (HUD FMR needs an API token, so it is not used). Cash-flow assumptions are
 * editable; defaults are typical KY buy-and-hold starting points, not advice.
 */
export interface InvestAssumptions {
  /** Fraction of price paid in cash (0.25 = 25% down). */
  downPaymentPct: number;
  /** Annual mortgage rate (0.07 = 7%). */
  interestRate: number;
  loanYears: number;
  vacancyPct: number;
  managementPct: number;
  maintenancePct: number;
  /** Annual homeowners insurance as a fraction of list price (0.005 = 0.5%). */
  insurancePct: number;
  /** Fallback annual property tax as a fraction of list price when the listing has no tax (0.009 ≈ 0.9% KY). */
  taxRatePct: number;
}

export const DEFAULT_ASSUMPTIONS: InvestAssumptions = {
  downPaymentPct: 0.25,
  interestRate: 0.07,
  loanYears: 30,
  vacancyPct: 0.08,
  managementPct: 0.08,
  maintenancePct: 0.05,
  insurancePct: 0.005,
  taxRatePct: 0.009,
};

export function normalizeAssumptions(raw: unknown): InvestAssumptions {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = typeof v === "number" && Number.isFinite(v) ? v : fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    downPaymentPct: num(r.downPaymentPct, DEFAULT_ASSUMPTIONS.downPaymentPct, 0, 1),
    interestRate: num(r.interestRate, DEFAULT_ASSUMPTIONS.interestRate, 0, 0.2),
    loanYears: num(r.loanYears, DEFAULT_ASSUMPTIONS.loanYears, 1, 40),
    vacancyPct: num(r.vacancyPct, DEFAULT_ASSUMPTIONS.vacancyPct, 0, 0.5),
    managementPct: num(r.managementPct, DEFAULT_ASSUMPTIONS.managementPct, 0, 0.4),
    maintenancePct: num(r.maintenancePct, DEFAULT_ASSUMPTIONS.maintenancePct, 0, 0.4),
    insurancePct: num(r.insurancePct, DEFAULT_ASSUMPTIONS.insurancePct, 0, 0.05),
    taxRatePct: num(r.taxRatePct, DEFAULT_ASSUMPTIONS.taxRatePct, 0, 0.05),
  };
}

export type RentSource = "zillow" | "zillow-per-unit" | "acs" | "acs-per-unit";
export type OnePct = "pass" | "near" | "fail";

export const ONE_PCT_LABEL: Record<OnePct, string> = {
  pass: "1% pass",
  near: "1% near",
  fail: "1% fail",
};

export interface InvestInput {
  listPrice: number;
  /** Zillow rent Zestimate as it appears on the page (may be whole-property or one unit). */
  rentZestimate?: number;
  /** Explicit monthly rents for each unit, when the page lists them. */
  unitRents?: number[];
  /** Number of units (duplex = 2, etc.). */
  units?: number;
  /** ACS median gross rent (typically one unit) for the tract/ZIP, used when Zillow has no rent. */
  acsRent?: number;
  /** Annual tax from the listing, if present. */
  taxAnnual?: number;
  taxAssessedValue?: number;
  /** Zillow's propertyTaxRate: 0.84 means 0.84%. */
  propertyTaxRate?: number;
  assumptions?: Partial<InvestAssumptions>;
}

export interface InvestResult {
  rent: number;
  rentSource: RentSource;
  rentSourceLabel: string;
  unitsUsed: number;
  /** Monthly rent / list price (0.0112 = 1.12%). */
  ratio: number;
  /** Display form, e.g. "1.12%". */
  ratioPct: string;
  onePct: OnePct;
  /** Annual rent / list price. */
  grossYield: number;
  /** Estimated monthly cash flow (can be negative). */
  cashFlow: number;
  taxMonthly: number;
  insuranceMonthly: number;
  vacancyMonthly: number;
  managementMonthly: number;
  maintenanceMonthly: number;
  debtMonthly: number;
  investScore: number;
  confidence: "high" | "medium" | "low";
  reason: string;
}

export function formatRatio(ratio: number | undefined): string {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(2)}%`;
}

export function onePctBand(ratio: number): OnePct {
  if (ratio >= 0.01) return "pass";
  if (ratio >= 0.008) return "near";
  return "fail";
}

/** Monthly principal & interest for a fully amortizing loan. */
export function monthlyDebt(principal: number, annualRate: number, years: number): number {
  if (principal <= 0) return 0;
  const n = Math.max(1, Math.round(years * 12));
  const r = annualRate / 12;
  if (r <= 0) return principal / n;
  const f = Math.pow(1 + r, n);
  return (principal * r * f) / (f - 1);
}

export interface ResolvedRent {
  rent: number;
  source: RentSource;
  unitsUsed: number;
}

/**
 * Prefer summed unit rents, then Zillow's rent Zestimate (multiplied by unit count when it is
 * clearly a per-unit figure on a multi-family), then ACS median rent × units.
 */
export function resolveRent(input: Pick<InvestInput, "listPrice" | "rentZestimate" | "unitRents" | "units" | "acsRent">): ResolvedRent | undefined {
  const units = input.units != null && input.units >= 2 ? Math.round(input.units) : 1;
  const unitRents = (input.unitRents ?? []).filter((n) => Number.isFinite(n) && n > 0);
  if (unitRents.length) {
    const rent = unitRents.reduce((s, n) => s + n, 0);
    return { rent, source: unitRents.length > 1 ? "zillow-per-unit" : "zillow", unitsUsed: Math.max(units, unitRents.length) };
  }
  const zest = input.rentZestimate;
  if (zest && zest > 0) {
    // A whole-building 1% rent on a cheap duplex is hundreds of dollars * units; a ~$1,500 figure
    // on an $800k 4-unit is almost certainly one unit. Only multiply when the raw ratio is < 0.4%.
    if (units >= 2 && input.listPrice > 0 && zest / input.listPrice < 0.004) {
      return { rent: zest * units, source: "zillow-per-unit", unitsUsed: units };
    }
    return { rent: zest, source: "zillow", unitsUsed: units };
  }
  if (input.acsRent && input.acsRent > 0) {
    const rent = units >= 2 ? input.acsRent * units : input.acsRent;
    return { rent, source: units >= 2 ? "acs-per-unit" : "acs", unitsUsed: units };
  }
  return undefined;
}

const SOURCE_LABEL: Record<RentSource, string> = {
  zillow: "Zillow rent Zestimate",
  "zillow-per-unit": "Zillow rent Zestimate × units",
  acs: "ACS median gross rent",
  "acs-per-unit": "ACS median gross rent × units",
};

function annualTax(input: InvestInput, a: InvestAssumptions): number {
  if (input.taxAnnual && input.taxAnnual > 0) return input.taxAnnual;
  const raw = input.propertyTaxRate;
  // 0.84 → 0.84%; 0.0084 is already a fraction.
  const rate = raw == null ? a.taxRatePct : raw > 0.2 ? raw / 100 : raw;
  const base = input.taxAssessedValue && input.taxAssessedValue > 0 ? input.taxAssessedValue : input.listPrice;
  return base * rate;
}

export function scoreInvest(input: InvestInput): InvestResult | undefined {
  if (!input.listPrice || input.listPrice <= 0) return undefined;
  const resolved = resolveRent(input);
  if (!resolved) return undefined;
  const a = normalizeAssumptions(input.assumptions);
  const rent = Math.round(resolved.rent);
  const ratio = rent / input.listPrice;
  const taxMonthly = annualTax(input, a) / 12;
  const insuranceMonthly = (input.listPrice * a.insurancePct) / 12;
  const vacancyMonthly = rent * a.vacancyPct;
  const managementMonthly = rent * a.managementPct;
  const maintenanceMonthly = rent * a.maintenancePct;
  const principal = input.listPrice * (1 - a.downPaymentPct);
  const debtMonthly = monthlyDebt(principal, a.interestRate, a.loanYears);
  const cashFlow =
    rent - taxMonthly - insuranceMonthly - vacancyMonthly - managementMonthly - maintenanceMonthly - debtMonthly;
  const ratioScore = Math.min(100, Math.max(0, (ratio / 0.01) * 70));
  const cfScore = Math.min(25, Math.max(-25, cashFlow / 20));
  const investScore = Math.round(Math.min(100, Math.max(0, ratioScore + cfScore)));
  const onePct = onePctBand(ratio);
  const confidence: InvestResult["confidence"] =
    resolved.source === "zillow" || resolved.source === "zillow-per-unit" ? "medium" : "low";
  const yieldPct = ((rent * 12) / input.listPrice) * 100;
  const reason = `${formatRatio(ratio)} rent-to-price (${SOURCE_LABEL[resolved.source]})${resolved.unitsUsed > 1 ? `, ${resolved.unitsUsed} units` : ""} · ${ONE_PCT_LABEL[onePct]} · ${yieldPct.toFixed(1)}% gross yield · cash flow ${cashFlow >= 0 ? "+" : "−"}$${Math.abs(Math.round(cashFlow)).toLocaleString("en-US")}/mo`;
  return {
    rent,
    rentSource: resolved.source,
    rentSourceLabel: SOURCE_LABEL[resolved.source],
    unitsUsed: resolved.unitsUsed,
    ratio,
    ratioPct: formatRatio(ratio),
    onePct,
    grossYield: (rent * 12) / input.listPrice,
    cashFlow,
    taxMonthly,
    insuranceMonthly,
    vacancyMonthly,
    managementMonthly,
    maintenanceMonthly,
    debtMonthly,
    investScore,
    confidence,
    reason,
  };
}

export type InvestSortKey = "bargain" | "invest" | "rentRatio" | "cashFlow";

/** Sort key for rent-ratio / cash-flow / investment lists: missing rent goes last. */
export function investSortValue(sort: InvestSortKey, r: { score?: number; investScore?: number; rentRatio?: number; cashFlow?: number }): number | undefined {
  if (sort === "bargain") return r.score;
  if (sort === "invest") return r.investScore;
  if (sort === "rentRatio") return r.rentRatio;
  return r.cashFlow;
}
