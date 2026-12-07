/**
 * Buy-and-rent return model, shared by the Chrome extension (imported as a module) and the report page (a synced copy at
 * report/shared/returns.js; a unit test keeps the two identical). Plain ES module, no dependencies, no network.
 *
 * Model: buy at `price`, pay down + closing in cash, hold `holdYears`, then sell. Year by year: rent grows at
 * `rentGrowth`; vacancy, management and maintenance/capex are percentages of that rent; property tax and insurance grow at
 * `expenseGrowth`; HOA dues (`hoaMonthly`, year 1) also grow at `expenseGrowth`; the loan is a fixed-rate amortizing mortgage; the home value grows at `appreciation` from `startValue`.
 * Exit: sale value minus `sellingCostPct` minus the remaining loan balance.
 */

export const LONG_RUN_APPRECIATION = 0.035;
export const MIN_APPRECIATION = 0.01;
export const MAX_APPRECIATION = 0.07;
/** Conservative / optimistic scenarios are the expected rate -/+ this many percentage points. */
export const SCENARIO_SPREAD = 0.02;

export const DEFAULT_RETURN_SETTINGS = {
  holdYears: 5,
  rentGrowth: 0.03,
  expenseGrowth: 0.03,
  sellingCostPct: 0.07,
  /** Which scenarios start from the Zestimate (instant equity when price < Zestimate): "optimistic" | "all" | "off". */
  zestimateStart: "optimistic",
};

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const isNum = (n) => typeof n === "number" && Number.isFinite(n);

/** Monthly principal + interest for a fully amortizing loan. */
export function monthlyPayment(principal, annualRate, years) {
  if (!(principal > 0)) return 0;
  const n = Math.max(1, Math.round(years * 12));
  const r = annualRate / 12;
  if (r <= 0) return principal / n;
  const f = Math.pow(1 + r, n);
  return (principal * r * f) / (f - 1);
}

/** Remaining loan balance after `months` payments. */
export function loanBalance(principal, annualRate, years, months) {
  if (!(principal > 0)) return 0;
  const n = Math.max(1, Math.round(years * 12));
  if (months >= n) return 0;
  const r = annualRate / 12;
  if (r <= 0) return principal * (1 - months / n);
  const pmt = monthlyPayment(principal, annualRate, years);
  const f = Math.pow(1 + r, months);
  return principal * f - pmt * ((f - 1) / r);
}

/** Internal rate of return of yearly cash flows (flows[0] is the up-front outlay, negative). Null if there is none. */
export function irr(flows) {
  if (!flows.length || !(flows[0] < 0)) return null;
  const npv = (rate) => flows.reduce((s, cf, t) => s + cf / Math.pow(1 + rate, t), 0);
  let lo = -0.99;
  let hi = 10;
  if (npv(lo) < 0) return lo; // loses more than everything we could discount away
  if (npv(hi) > 0) return hi;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/**
 * @param {object} i
 * @param {number} i.price purchase price (offer)
 * @param {number} i.rentMonthly year-1 monthly rent
 * @param {number} i.taxAnnual year-1 property tax, dollars
 * @param {number} i.insuranceAnnual year-1 insurance, dollars
 * @param {number} i.vacancyPct @param {number} i.managementPct @param {number} i.maintenancePct fractions of rent
 * @param {number} i.downPaymentPct @param {number} i.interestRate @param {number} i.loanYears @param {number} i.closingPct
 * @param {number} [i.hoaMonthly] year-1 HOA dues, dollars per month (grows with expenseGrowth)
 * @param {number} [i.rentGrowth] @param {number} [i.expenseGrowth] @param {number} [i.sellingCostPct] @param {number} [i.holdYears]
 * @param {number} i.appreciation annual home value growth (0.04 = 4%)
 * @param {number} [i.startValue] home value at purchase (defaults to price; a Zestimate above price is instant equity)
 */
export function modelReturns(i) {
  const d = DEFAULT_RETURN_SETTINGS;
  const hold = Math.max(1, Math.round(i.holdYears ?? d.holdYears));
  const rentGrowth = i.rentGrowth ?? d.rentGrowth;
  const expenseGrowth = i.expenseGrowth ?? d.expenseGrowth;
  const sellingCostPct = i.sellingCostPct ?? d.sellingCostPct;
  const price = i.price;
  const startValue = isNum(i.startValue) && i.startValue > 0 ? i.startValue : price;
  const downPayment = price * i.downPaymentPct;
  const closing = price * i.closingPct;
  const loan = price - downPayment;
  const debtAnnual = monthlyPayment(loan, i.interestRate, i.loanYears) * 12;
  const cashInvested = downPayment + closing;

  const years = [];
  let cashFlowTotal = 0;
  for (let y = 1; y <= hold; y++) {
    const rent = i.rentMonthly * 12 * Math.pow(1 + rentGrowth, y - 1);
    const grow = Math.pow(1 + expenseGrowth, y - 1);
    const tax = i.taxAnnual * grow;
    const insurance = i.insuranceAnnual * grow;
    const hoa = (i.hoaMonthly ?? 0) * 12 * grow;
    const variable = rent * (i.vacancyPct + i.managementPct + i.maintenancePct);
    const expenses = tax + insurance + hoa + variable;
    const cashFlow = rent - expenses - debtAnnual;
    const balance = loanBalance(loan, i.interestRate, i.loanYears, y * 12);
    const value = startValue * Math.pow(1 + i.appreciation, y);
    cashFlowTotal += cashFlow;
    years.push({ year: y, rent, expenses, debt: debtAnnual, cashFlow, balance, value, equity: value - balance });
  }
  const last = years[hold - 1];
  const selling = last.value * sellingCostPct;
  const netProceeds = last.value - selling - last.balance;
  const flows = [-cashInvested, ...years.map((y) => y.cashFlow)];
  flows[hold] += netProceeds;
  const totalReturn = cashFlowTotal + netProceeds;
  const paydown = loan - last.balance;
  return {
    appreciation: i.appreciation,
    holdYears: hold,
    price,
    startValue,
    instantEquity: startValue - price,
    cashInvested,
    downPayment,
    closing,
    loan,
    years,
    exit: { value: last.value, selling, balance: last.balance, netProceeds },
    irr: cashInvested > 0 ? irr(flows) : null,
    profit: totalReturn - cashInvested,
    equityMultiple: cashInvested > 0 ? totalReturn / cashInvested : null,
    avgCashOnCash: cashInvested > 0 ? cashFlowTotal / hold / cashInvested : null,
    /** profit = cashFlow + paydown + appreciation - costs (closing + selling) */
    split: { cashFlow: cashFlowTotal, paydown, appreciation: last.value - price, costs: closing + selling },
  };
}

// ---------- appreciation ----------

/**
 * Expected annual appreciation for a ZIP from the baked-in data (shared/appreciation.json):
 *   hist     = 0.6 * 10-yr CAGR + 0.4 * 5-yr CAGR            (whichever exist)
 *   tempered = 0.5 * hist + 0.5 * 3.5% long-run              (do not extrapolate the 2020-22 spike)
 *   nudge    = 0.2 * (Zillow 1-yr forecast - tempered)
 *   tilt     = clamp(0.2 * (county pop CAGR - 0.5%) + 0.1 * (county income CAGR - 3%), -0.3pt, +0.3pt)
 *   expected = clamp(tempered + nudge + tilt, 1%, 7%)
 * Conservative = max(0, expected - 2pts); optimistic = expected + 2pts. `override` (a fraction) replaces expected.
 * @param {object} data parsed appreciation.json
 * @param {string|undefined} zip five-digit ZIP
 * @param {number|null|undefined} override annual rate as a fraction, e.g. 0.05
 */
export function appreciationFor(data, zip, override) {
  const z = zip && data?.zips?.[String(zip).slice(0, 5)];
  const county = z ? data.counties?.[z.county] : undefined;
  const longRun = data?.longRun ?? LONG_RUN_APPRECIATION;
  const c5 = isNum(z?.c5) ? z.c5 : null;
  const c10 = isNum(z?.c10) ? z.c10 : null;
  const f1 = isNum(z?.f1) ? z.f1 : null;
  let hist = null;
  if (c5 != null && c10 != null) hist = 0.6 * c10 + 0.4 * c5;
  else hist = c10 ?? c5;
  const tempered = hist == null ? longRun : 0.5 * hist + 0.5 * longRun;
  const nudge = f1 == null ? 0 : 0.2 * (f1 - tempered);
  const tilt = county ? clamp(0.2 * (county.popCagr - 0.005) + 0.1 * (county.incomeCagr - 0.03), -0.003, 0.003) : 0;
  let expected = clamp(tempered + nudge + tilt, MIN_APPRECIATION, MAX_APPRECIATION);
  let source = z ? "zip" : "default";
  if (isNum(override)) {
    expected = Math.max(0, override);
    source = "override";
  }
  const out = {
    zip: z ? String(zip).slice(0, 5) : undefined,
    source,
    c5,
    c10,
    f1,
    hist,
    tempered,
    nudge,
    tilt,
    expected,
    conservative: Math.max(0, expected - SCENARIO_SPREAD),
    optimistic: expected + SCENARIO_SPREAD,
  };
  out.text = describeAppreciation(out);
  return out;
}

const p1 = (n) => `${(n * 100).toFixed(1)}%`;

/** e.g. "ZIP 40475: 10-yr 5.8%/yr, 5-yr 4.4%/yr, Zillow 1-yr forecast 1.6% → expected 4.1%". */
export function describeAppreciation(a) {
  if (a.source === "override") return `Your appreciation setting → expected ${p1(a.expected)}`;
  if (a.source === "default") return `No ZIP data for this ZIP: long-run ${p1(a.expected)} → expected ${p1(a.expected)}`;
  const bits = [];
  if (a.c10 != null) bits.push(`10-yr ${p1(a.c10)}/yr`);
  if (a.c5 != null) bits.push(`5-yr ${p1(a.c5)}/yr`);
  if (a.f1 != null) bits.push(`Zillow 1-yr forecast ${p1(a.f1)}`);
  return `ZIP ${a.zip}: ${bits.join(", ")} → expected ${p1(a.expected)}`;
}

/** Whether a scenario starts from the Zestimate under the user's setting. */
export function startsFromZestimate(mode, scenario) {
  return mode === "all" || (mode !== "off" && scenario === "optimistic");
}

/**
 * Conservative / expected / optimistic runs of the same deal.
 * @param {object} input modelReturns input minus `appreciation` and `startValue`
 * @param {object} appr result of appreciationFor
 * @param {{zestimate?: number, zestimateStart?: string}} [opts]
 */
export function modelScenarios(input, appr, opts = {}) {
  const mode = opts.zestimateStart ?? DEFAULT_RETURN_SETTINGS.zestimateStart;
  const run = (scenario) =>
    modelReturns({
      ...input,
      appreciation: appr[scenario],
      startValue: isNum(opts.zestimate) && startsFromZestimate(mode, scenario) ? opts.zestimate : undefined,
    });
  return { conservative: run("conservative"), expected: run("expected"), optimistic: run("optimistic") };
}

// ---------- one-call underwriting (used by the report, which has price + rent + ZIP and nothing else) ----------

/** Deal assumptions used when nothing else is known; the extension's defaults match (a unit test keeps them in sync). */
export const DEFAULT_DEAL_ASSUMPTIONS = {
  downPaymentPct: 0.25,
  interestRate: 0.07,
  loanYears: 30,
  closingPct: 0.03,
  vacancyPct: 0.08,
  managementPct: 0.08,
  maintenancePct: 0.1,
  insurancePct: 0.005,
  /** Property tax as a fraction of price when the listing has no tax figure (about 0.9% in KY). */
  taxRatePct: 0.009,
  ...DEFAULT_RETURN_SETTINGS,
  /** Global appreciation override as a fraction, or null to use the ZIP data. */
  appreciationOverride: null,
};

/**
 * @param {{price: number, rent: number, zip?: string, zestimate?: number, taxAnnual?: number, hoaMonthly?: number}} listing
 * @param {object} [assumptions] partial DEFAULT_DEAL_ASSUMPTIONS
 * @param {object} [data] parsed appreciation.json
 * @returns {{appreciation: object, scenarios: object} | null} null when there is no price or rent
 */
export function underwrite(listing, assumptions, data) {
  const a = { ...DEFAULT_DEAL_ASSUMPTIONS, ...assumptions };
  if (!(listing.price > 0) || !(listing.rent > 0)) return null;
  const appreciation = appreciationFor(data, listing.zip, a.appreciationOverride);
  const scenarios = modelScenarios(
    {
      price: listing.price,
      rentMonthly: listing.rent,
      taxAnnual: isNum(listing.taxAnnual) ? listing.taxAnnual : listing.price * a.taxRatePct,
      insuranceAnnual: listing.price * a.insurancePct,
      hoaMonthly: isNum(listing.hoaMonthly) && listing.hoaMonthly > 0 ? listing.hoaMonthly : 0,
      vacancyPct: a.vacancyPct,
      managementPct: a.managementPct,
      maintenancePct: a.maintenancePct,
      downPaymentPct: a.downPaymentPct,
      interestRate: a.interestRate,
      loanYears: a.loanYears,
      closingPct: a.closingPct,
      rentGrowth: a.rentGrowth,
      expenseGrowth: a.expenseGrowth,
      sellingCostPct: a.sellingCostPct,
      holdYears: a.holdYears,
    },
    appreciation,
    { zestimate: listing.zestimate, zestimateStart: a.zestimateStart },
  );
  return { appreciation, scenarios };
}
