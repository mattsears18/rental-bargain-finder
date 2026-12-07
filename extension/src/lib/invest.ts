/**
 * Rental / investment math for the one property that is open: rent ratio, 1% rule, cash flow, cash-on-cash, cap rate,
 * GRM, cash needed, max offers, and an A-F grade driven mainly by rent ratio and cash flow.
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
  /** Closing costs as a fraction of price, paid in cash on top of the down payment (0.03 = 3%). */
  closingPct: number;
  /** Monthly cash flow the "max offer for target cash flow" aims for. */
  targetCashFlow: number;
  /** Hold-period model (shared/returns.js): rent and expense growth per year, selling costs, years held. */
  rentGrowth: number;
  expenseGrowth: number;
  sellingCostPct: number;
  holdYears: number;
  /** Global annual appreciation override as a fraction (0.04 = 4%); null uses the ZIP data. */
  appreciationOverride: number | null;
  /** Which scenarios start from the Zestimate (instant equity when price < Zestimate). */
  zestimateStart: "optimistic" | "all" | "off";
  /** When true, hide Zillow search-result cards below minRentRatio. */
  searchFilterOn: boolean;
  /** Minimum rent-to-price ratio to keep a search card visible (0.009 = 0.90%). */
  minRentRatio: number;
  /** When the search filter is on, still show cards that have no rent estimate. */
  showNoRent: boolean;
}

export const DEFAULT_ASSUMPTIONS: InvestAssumptions = {
  downPaymentPct: 0.25,
  interestRate: 0.07,
  loanYears: 30,
  vacancyPct: 0.08,
  managementPct: 0.08,
  /** Maintenance + capex reserve as a fraction of rent. */
  maintenancePct: 0.1,
  insurancePct: 0.005,
  taxRatePct: 0.009,
  closingPct: 0.03,
  targetCashFlow: 200,
  rentGrowth: 0.03,
  expenseGrowth: 0.03,
  sellingCostPct: 0.07,
  holdYears: 5,
  appreciationOverride: null,
  zestimateStart: "optimistic",
  searchFilterOn: true,
  minRentRatio: 0.009,
  showNoRent: false,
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
    closingPct: num(r.closingPct, DEFAULT_ASSUMPTIONS.closingPct, 0, 0.1),
    targetCashFlow: num(r.targetCashFlow, DEFAULT_ASSUMPTIONS.targetCashFlow, -5000, 20000),
    rentGrowth: num(r.rentGrowth, DEFAULT_ASSUMPTIONS.rentGrowth, -0.05, 0.15),
    expenseGrowth: num(r.expenseGrowth, DEFAULT_ASSUMPTIONS.expenseGrowth, -0.05, 0.15),
    sellingCostPct: num(r.sellingCostPct, DEFAULT_ASSUMPTIONS.sellingCostPct, 0, 0.2),
    holdYears: Math.round(num(r.holdYears, DEFAULT_ASSUMPTIONS.holdYears, 1, 30)),
    appreciationOverride:
      typeof r.appreciationOverride === "number" && Number.isFinite(r.appreciationOverride)
        ? Math.min(0.3, Math.max(-0.1, r.appreciationOverride))
        : null,
    zestimateStart: r.zestimateStart === "all" || r.zestimateStart === "off" ? r.zestimateStart : "optimistic",
    searchFilterOn: r.searchFilterOn !== false,
    minRentRatio: num(r.minRentRatio, DEFAULT_ASSUMPTIONS.minRentRatio, 0, 0.05),
    showNoRent: r.showNoRent === true,
  };
}

export type RentSource = "zillow" | "zillow-per-unit" | "acs" | "acs-per-unit";
export type OnePct = "pass" | "near" | "fail";

export const ONE_PCT_LABEL: Record<OnePct, string> = {
  pass: "1% pass ✓",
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
  livingAreaSqft?: number;
  /** Annual tax from the listing, if present. */
  taxAnnual?: number;
  taxAssessedValue?: number;
  /** Zillow's propertyTaxRate: 0.84 means 0.84%. */
  propertyTaxRate?: number;
  assumptions?: Partial<InvestAssumptions>;
  /** Monthly HOA dues (already normalized). */
  hoaMonthly?: number;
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
  zillow: "Zillow Rent Zestimate",
  "zillow-per-unit": "Zillow Rent Zestimate × units",
  acs: "ACS tract median rent (fallback)",
  "acs-per-unit": "ACS tract median rent × units (fallback)",
};

export type Grade = "A" | "B" | "C" | "D" | "F";

export function gradeFor(score: number): Grade {
  return score >= 85 ? "A" : score >= 70 ? "B" : score >= 55 ? "C" : score >= 40 ? "D" : "F";
}

/**
 * Annual tax. A tax figure from the listing (or an assessed value) is fixed; otherwise it is a rate on whatever
 * price is being tested, which matters for the max-offer solve.
 */
export type TaxSource = "listing" | "assessed" | "estimated";
function taxModel(input: InvestInput, a: InvestAssumptions): { fixedAnnual: number; perDollarAnnual: number; source: TaxSource; rate: number } {
  const raw = input.propertyTaxRate;
  const rate = raw == null ? a.taxRatePct : raw > 0.2 ? raw / 100 : raw;
  if (input.taxAnnual && input.taxAnnual > 0) return { fixedAnnual: input.taxAnnual, perDollarAnnual: 0, source: "listing", rate };
  if (input.taxAssessedValue && input.taxAssessedValue > 0) return { fixedAnnual: input.taxAssessedValue * rate, perDollarAnnual: 0, source: "assessed", rate };
  return { fixedAnnual: 0, perDollarAnnual: rate, source: "estimated", rate };
}

export interface InvestResult {
  rent: number;
  rentSource: RentSource;
  rentSourceLabel: string;
  unitsUsed: number;
  listPrice: number;
  /** Monthly rent / list price (0.0112 = 1.12%). */
  ratio: number;
  /** Display form, e.g. "1.12%". */
  ratioPct: string;
  onePct: OnePct;
  /** Annual rent / list price. */
  grossYield: number;
  /** Gross rent multiplier: price / annual rent. */
  grm: number;
  /** Estimated monthly cash flow (can be negative). */
  cashFlow: number;
  taxMonthly: number;
  insuranceMonthly: number;
  vacancyMonthly: number;
  managementMonthly: number;
  maintenanceMonthly: number;
  hoaMonthly: number;
  debtMonthly: number;
  /** Net operating income per year (rent less vacancy, tax, insurance, management, maintenance, HOA; before debt). */
  noiAnnual: number;
  /** NOI / price. */
  capRate: number;
  downPayment: number;
  closingCosts: number;
  /** Down payment + closing costs. */
  cashNeeded: number;
  /** Annual cash flow / cash needed. */
  cashOnCash: number | undefined;
  pricePerSqft?: number;
  /** Price per unit, only for multi-unit properties. */
  pricePerUnit?: number;
  /** Highest price at which monthly rent is still 1.00% of price. */
  maxOffer1Pct: number;
  /** Highest price that still reaches the target monthly cash flow (undefined when no positive price does). */
  maxOfferTargetCf: number | undefined;
  targetCashFlow: number;
  taxSource: TaxSource;
  /** Fraction used for insurance (of price, per year). */
  insurancePct: number;
  interestRate: number;
  loanYears: number;
  loanAmount: number;
  vacancyPct: number;
  managementPct: number;
  maintenancePct: number;
  /** 0-100 driven by rent ratio (70 pts at 1%) with a cash-flow adjustment of ±25. */
  investScore: number;
  grade: Grade;
  confidence: "high" | "medium" | "low";
}

export function scoreInvest(input: InvestInput): InvestResult | undefined {
  if (!input.listPrice || input.listPrice <= 0) return undefined;
  const resolved = resolveRent(input);
  if (!resolved) return undefined;
  const a = normalizeAssumptions(input.assumptions);
  const price = input.listPrice;
  const rent = Math.round(resolved.rent);
  const ratio = rent / price;
  const tax = taxModel(input, a);
  const taxMonthly = (tax.fixedAnnual + tax.perDollarAnnual * price) / 12;
  const insuranceMonthly = (price * a.insurancePct) / 12;
  const vacancyMonthly = rent * a.vacancyPct;
  const managementMonthly = rent * a.managementPct;
  const maintenanceMonthly = rent * a.maintenancePct;
  const hoaMonthly = input.hoaMonthly && input.hoaMonthly > 0 ? input.hoaMonthly : 0;
  const debtPerDollar = monthlyDebt(1 - a.downPaymentPct, a.interestRate, a.loanYears);
  const debtMonthly = debtPerDollar * price;
  const operatingMonthly = taxMonthly + insuranceMonthly + vacancyMonthly + managementMonthly + maintenanceMonthly + hoaMonthly;
  const cashFlow = rent - operatingMonthly - debtMonthly;
  const noiAnnual = (rent - operatingMonthly) * 12;
  const downPayment = price * a.downPaymentPct;
  const closingCosts = price * a.closingPct;
  const cashNeeded = downPayment + closingCosts;
  const ratioScore = Math.min(100, Math.max(0, (ratio / 0.01) * 70));
  const cfScore = Math.min(25, Math.max(-25, cashFlow / 20));
  const investScore = Math.round(Math.min(100, Math.max(0, ratioScore + cfScore)));
  // cash flow is linear in price: cf(P) = rent·(1−vac−mgmt−maint) − fixedTax/12 − hoa − P·(taxRate/12 + ins/12 + debtPerDollar)
  const A = rent * (1 - a.vacancyPct - a.managementPct - a.maintenancePct) - tax.fixedAnnual / 12 - hoaMonthly;
  const B = tax.perDollarAnnual / 12 + a.insurancePct / 12 + debtPerDollar;
  const solved = B > 0 ? (A - a.targetCashFlow) / B : undefined;
  const units = resolved.unitsUsed;
  return {
    rent,
    rentSource: resolved.source,
    rentSourceLabel: SOURCE_LABEL[resolved.source],
    unitsUsed: units,
    listPrice: price,
    ratio,
    ratioPct: formatRatio(ratio),
    onePct: onePctBand(ratio),
    grossYield: (rent * 12) / price,
    grm: price / (rent * 12),
    cashFlow,
    taxMonthly,
    insuranceMonthly,
    vacancyMonthly,
    managementMonthly,
    maintenanceMonthly,
    hoaMonthly,
    debtMonthly,
    noiAnnual,
    capRate: noiAnnual / price,
    downPayment,
    closingCosts,
    cashNeeded,
    cashOnCash: cashNeeded > 0 ? (cashFlow * 12) / cashNeeded : undefined,
    pricePerSqft: input.livingAreaSqft && input.livingAreaSqft > 0 ? price / input.livingAreaSqft : undefined,
    pricePerUnit: units >= 2 ? price / units : undefined,
    maxOffer1Pct: Math.floor(rent / 0.01),
    maxOfferTargetCf: solved != null && solved > 0 ? Math.floor(solved) : undefined,
    targetCashFlow: a.targetCashFlow,
    investScore,
    taxSource: tax.source,
    insurancePct: a.insurancePct,
    interestRate: a.interestRate,
    loanYears: a.loanYears,
    loanAmount: price * (1 - a.downPaymentPct),
    vacancyPct: a.vacancyPct,
    managementPct: a.managementPct,
    maintenancePct: a.maintenancePct,
    grade: gradeFor(investScore),
    confidence: resolved.source === "zillow" || resolved.source === "zillow-per-unit" ? "medium" : "low",
  };
}

/** Rent ratio from data already on a Zillow search card (price + rent Zestimate / unit rents). No ACS, no network. */
export function quickRatio(l: { listPrice?: number; rentZestimate?: number; unitRents?: number[]; units?: number }):
  | { rent: number; ratio: number; ratioPct: string; onePct: OnePct }
  | undefined {
  if (!l.listPrice || l.listPrice <= 0) return undefined;
  const r = resolveRent({ listPrice: l.listPrice, rentZestimate: l.rentZestimate, unitRents: l.unitRents, units: l.units });
  if (!r) return undefined;
  const ratio = r.rent / l.listPrice;
  return { rent: Math.round(r.rent), ratio, ratioPct: formatRatio(ratio), onePct: onePctBand(ratio) };
}

/**
 * Whether a Zillow search-result card should be hidden given its already-computed rent-to-price ratio
 * (undefined when the card has no rent estimate). Pure; the content script applies it with display:none.
 */
export function hideSearchCard(
  ratio: number | undefined,
  a: Pick<InvestAssumptions, "searchFilterOn" | "minRentRatio" | "showNoRent">,
): boolean {
  if (a.searchFilterOn === false) return false;
  if (ratio == null || !Number.isFinite(ratio)) return !a.showNoRent;
  return ratio < a.minRentRatio;
}

/** Condos, townhomes, and co-ops almost always have dues; show “HOA unknown” when the listing has none. */
export function needsHoaWarning(homeType: string | undefined): boolean {
  return /condo|town\s*hous|townhome|co-?op|apartment|\btic\b/i.test(homeType ?? "");
}

const HIGH_COST_STATES = new Set(["CA", "NY", "HI", "MA", "DC", "WA", "CO", "NJ", "MD", "CT"]);
/** 3-digit ZIP prefixes for expensive metros (SF, LA, NYC, Seattle, Boston, DC, Denver…). */
const HIGH_COST_ZIP3 = /^(941|940|943|900|902|904|100|101|102|981|021|022|200|802|803)$/;

export function isHighCostArea(state?: string, zip?: string, price?: number): boolean {
  const st = (state ?? "").toUpperCase();
  if (HIGH_COST_STATES.has(st)) return true;
  if (HIGH_COST_ZIP3.test((zip ?? "").slice(0, 3))) return true;
  return (price ?? 0) >= 600_000;
}

/**
 * Flag a rent figure that is probably a building-level Zestimate or otherwise not believable for this unit.
 * Triggers when rent/sqft is above ~$4, or when rent/price is above 1% in a high-cost area.
 */
export function unusualRentWarning(opts: {
  rent: number;
  price: number;
  sqft?: number;
  state?: string;
  zip?: string;
  source: RentSource;
  unitsUsed: number;
}): string | undefined {
  if (!(opts.rent > 0) || !(opts.price > 0)) return undefined;
  const ratio = opts.rent / opts.price;
  const psf = opts.sqft && opts.sqft > 0 ? opts.rent / opts.sqft : undefined;
  const highCost = isHighCostArea(opts.state, opts.zip, opts.price);
  const reasons: string[] = [];
  if (psf != null && psf > 4) reasons.push(`$${psf.toFixed(2)}/sqft (above ~$4/sqft)`);
  if (ratio > 0.01 && highCost) reasons.push(`${(ratio * 100).toFixed(2)}% of list price, which is unusually high for this area`);
  if (!reasons.length) return undefined;
  const how =
    opts.source === "zillow-per-unit"
      ? `Zillow Rent Zestimate × ${opts.unitsUsed} units`
      : opts.source === "zillow"
        ? "Zillow's Rent Zestimate (read as a whole-property figure, not a per-unit sum)"
        : "the fallback census rent";
  const size = opts.sqft && opts.sqft > 0 ? ` on ${opts.sqft.toLocaleString("en-US")} sqft` : "";
  return `Rent looks unusual: ${how} is $${Math.round(opts.rent).toLocaleString("en-US")}/mo${size}, ${reasons.join(", ")}. Confirm on the listing before you trust these numbers.`;
}

export type HoaSource = "listing" | "override" | "none";

export interface CashFlowLine {
  label: string;
  value: string;
  note?: string;
  kind?: "plain" | "minus" | "total" | "info";
}

const usd = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`;
const signed = (n: number) => `${n < 0 ? "−" : n > 0 ? "" : ""}${usd(n)}`;

/** Every line of the monthly cash-flow math, for the on-page card and the side panel. */
export function cashFlowDetails(
  inv: InvestResult,
  opts: { hoaSource?: HoaSource; hoaUnknown?: boolean } = {},
): CashFlowLine[] {
  const effective = inv.rent - inv.vacancyMonthly;
  const operating = inv.taxMonthly + inv.insuranceMonthly + inv.hoaMonthly + inv.managementMonthly + inv.maintenanceMonthly + inv.vacancyMonthly;
  const taxNote =
    inv.taxSource === "listing"
      ? "from the listing"
      : inv.taxSource === "assessed"
        ? "from the assessed value"
        : "estimated from the tax-rate assumption";
  const hoaNote =
    opts.hoaUnknown && inv.hoaMonthly === 0
      ? "HOA unknown — this type of home usually has dues"
      : opts.hoaSource === "override"
        ? "your override"
        : opts.hoaSource === "listing" || inv.hoaMonthly > 0
          ? "from the listing"
          : "none on the listing";
  const vacPct = `${Math.round(inv.vacancyPct * 100)}%`;
  const mgmtPct = `${Math.round(inv.managementPct * 100)}%`;
  const maintPct = `${Math.round(inv.maintenancePct * 100)}%`;
  const insPct = `${+(inv.insurancePct * 100).toFixed(2)}% of price / year`;
  const ratePct = `${+(inv.interestRate * 100).toFixed(3)}%`;
  const noiMo = inv.noiAnnual / 12;
  return [
    { label: "Gross rent", value: `${usd(inv.rent)}/mo` },
    { label: `Vacancy (${vacPct})`, value: `−${usd(inv.vacancyMonthly)}/mo`, kind: "minus" },
    { label: "Effective rent", value: `${usd(effective)}/mo`, kind: "total" },
    { label: "Mortgage (P&I)", value: `−${usd(inv.debtMonthly)}/mo`, note: `loan ${usd(inv.loanAmount)} at ${ratePct} for ${inv.loanYears} years` },
    { label: "Property tax", value: `−${usd(inv.taxMonthly)}/mo`, note: taxNote },
    { label: "Insurance", value: `−${usd(inv.insuranceMonthly)}/mo`, note: insPct },
    { label: "HOA", value: inv.hoaMonthly > 0 ? `−${usd(inv.hoaMonthly)}/mo` : "$0/mo", note: hoaNote },
    { label: `Management (${mgmtPct})`, value: `−${usd(inv.managementMonthly)}/mo`, kind: "minus" },
    { label: `Maintenance + capex (${maintPct})`, value: `−${usd(inv.maintenanceMonthly)}/mo`, kind: "minus" },
    { label: "Total expenses", value: `−${usd(operating + inv.debtMonthly)}/mo`, note: "vacancy, tax, insurance, HOA, management, maintenance, and P&I", kind: "total" },
    { label: "NOI", value: `${signed(noiMo)}/mo`, note: `${usd(inv.noiAnnual)}/yr · effective rent minus operating expenses (before debt)` },
    { label: "Monthly cash flow", value: `${signed(inv.cashFlow)}/mo`, note: "NOI minus P&I", kind: "total" },
    { label: "Cash invested", value: usd(inv.cashNeeded), note: `${usd(inv.downPayment)} down + ${usd(inv.closingCosts)} closing` },
    { label: "Cap rate", value: `${(inv.capRate * 100).toFixed(1)}%`, note: `NOI ${usd(inv.noiAnnual)} ÷ price ${usd(inv.listPrice)}`, kind: "info" },
    { label: "Cash-on-cash", value: inv.cashOnCash == null ? "—" : `${(inv.cashOnCash * 100).toFixed(1)}%`, note: `annual cash flow ${signed(inv.cashFlow * 12)} ÷ cash invested ${usd(inv.cashNeeded)}`, kind: "info" },
    { label: "1% max offer", value: usd(inv.maxOffer1Pct), note: `gross monthly rent ${usd(inv.rent)} ÷ 0.01 (rent-to-price, before expenses or HOA)`, kind: "info" },
  ];
}

export const CF_DETAILS_KEY = "cfDetailsOpen";

