export const LONG_RUN_APPRECIATION: number;
export const MIN_APPRECIATION: number;
export const MAX_APPRECIATION: number;
export const SCENARIO_SPREAD: number;
export interface ReturnSettings {
  holdYears: number;
  rentGrowth: number;
  expenseGrowth: number;
  sellingCostPct: number;
  zestimateStart: "optimistic" | "all" | "off";
}
export const DEFAULT_RETURN_SETTINGS: ReturnSettings;
export function monthlyPayment(principal: number, annualRate: number, years: number): number;
export function loanBalance(principal: number, annualRate: number, years: number, months: number): number;
export function irr(flows: number[]): number | null;
export interface ReturnInput {
  price: number;
  rentMonthly: number;
  taxAnnual: number;
  insuranceAnnual: number;
  /** Year-1 monthly HOA dues; grows with expenseGrowth. */
  hoaMonthly?: number;
  vacancyPct: number;
  managementPct: number;
  maintenancePct: number;
  downPaymentPct: number;
  interestRate: number;
  loanYears: number;
  closingPct: number;
  rentGrowth?: number;
  expenseGrowth?: number;
  sellingCostPct?: number;
  holdYears?: number;
  appreciation: number;
  startValue?: number;
}
export interface YearRow {
  year: number;
  rent: number;
  expenses: number;
  debt: number;
  cashFlow: number;
  balance: number;
  value: number;
  equity: number;
}
export interface ReturnResult {
  appreciation: number;
  holdYears: number;
  price: number;
  startValue: number;
  instantEquity: number;
  cashInvested: number;
  downPayment: number;
  closing: number;
  loan: number;
  years: YearRow[];
  exit: { value: number; selling: number; balance: number; netProceeds: number };
  irr: number | null;
  profit: number;
  equityMultiple: number | null;
  avgCashOnCash: number | null;
  split: { cashFlow: number; paydown: number; appreciation: number; costs: number };
}
export function modelReturns(input: ReturnInput): ReturnResult;
export interface AppreciationData {
  generated: string;
  asOf: string;
  forecastTo: string;
  longRun: number;
  sources: string[];
  counties: Record<string, { name: string; popCagr: number; pop: number; incomeCagr: number; income: number }>;
  zips: Record<string, { city: string; county: string; zhvi: number | null; c5: number | null; c10: number | null; f1?: number }>;
}
export interface Appreciation {
  zip?: string;
  source: "zip" | "default" | "override";
  c5: number | null;
  c10: number | null;
  f1: number | null;
  hist: number | null;
  tempered: number;
  nudge: number;
  tilt: number;
  expected: number;
  conservative: number;
  optimistic: number;
  text: string;
}
export function appreciationFor(data: AppreciationData | undefined, zip: string | undefined, override?: number | null): Appreciation;
export function describeAppreciation(a: Appreciation): string;
export function startsFromZestimate(mode: string | undefined, scenario: "conservative" | "expected" | "optimistic"): boolean;
export function modelScenarios(
  input: Omit<ReturnInput, "appreciation" | "startValue">,
  appr: Appreciation,
  opts?: { zestimate?: number; zestimateStart?: string },
): { conservative: ReturnResult; expected: ReturnResult; optimistic: ReturnResult };
export interface DealAssumptions {
  downPaymentPct: number;
  interestRate: number;
  loanYears: number;
  closingPct: number;
  vacancyPct: number;
  managementPct: number;
  maintenancePct: number;
  insurancePct: number;
  taxRatePct: number;
  holdYears: number;
  rentGrowth: number;
  expenseGrowth: number;
  sellingCostPct: number;
  zestimateStart: "optimistic" | "all" | "off";
  appreciationOverride: number | null;
}
export const DEFAULT_DEAL_ASSUMPTIONS: DealAssumptions;
export function underwrite(
  listing: { price: number; rent: number; zip?: string; zestimate?: number; taxAnnual?: number; hoaMonthly?: number },
  assumptions?: Partial<DealAssumptions>,
  data?: AppreciationData,
): { appreciation: Appreciation; scenarios: { conservative: ReturnResult; expected: ReturnResult; optimistic: ReturnResult } } | null;
