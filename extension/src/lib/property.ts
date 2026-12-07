/**
 * The one property open on Zillow: what the service worker knows about it (PropertyState) and the numbers the side
 * panel and the on-page card show (analyzeProperty). Pure, so the panel, the card and the tests share one definition.
 */
import { appreciationFor, modelScenarios, type Appreciation, type AppreciationData, type ReturnResult } from "../../../shared/returns.js";
import appreciationData from "../../../shared/appreciation.json";
import { cashFlowDetails, needsHoaWarning, normalizeAssumptions, scoreInvest, unusualRentWarning, type CashFlowLine, type HoaSource, type InvestAssumptions, type InvestResult } from "./invest";
import type { LandCheck, Listing } from "./types";

/** storage.session key the side panel reads for a tab's open property. */
export const curKey = (tabId: number) => `cur:${tabId}`;

export interface PropertyState {
  listing: Listing;
  land?: LandCheck;
  landState: "pending" | "running" | "done";
  slopeState: "pending" | "done";
  updatedAt: number;
  /** Set per tab by the worker: this listing was picked from the scan-results list, not opened on Zillow. */
  pinned?: boolean;
}

export type Tone = "ok" | "warn" | "bad" | "muted";
export interface Row {
  id: string;
  label: string;
  text: string;
  tone: Tone;
}

export interface PropertyView {
  listing: Listing;
  invest?: InvestResult;
  /** Land-based deal risks (flood zone, slope, EPA sites). */
  risks: Row[];
  /** Price signals (price cuts, days on market, list vs Zestimate). */
  signals: Row[];
  /** FEMA flood zone, always shown (the on-page card shows this and no other land data). */
  flood: { text: string; tone: Tone };
  landPending: boolean;
  /** Hold-period (default 5-year) buy-and-rent returns, three scenarios; needs a rent estimate. */
  returns?: ReturnsView;
  hoaMonthly: number;
  hoaSource: HoaSource;
  hoaUnknown: boolean;
  rentWarning?: string;
  cashFlow?: CashFlowLine[];
  /** True when the flood lookup has been pending longer than FLOOD_WAIT_MS. */
  floodTimedOut?: boolean;
}

export interface ReturnsView {
  scenarios: { conservative: ReturnResult; expected: ReturnResult; optimistic: ReturnResult };
  appreciation: Appreciation;
  /** Purchase price used for the model (the offer if set, else the list price). */
  purchasePrice: number;
  offerSet: boolean;
  holdYears: number;
}

/** Per-property settings the user can change in the panel. Prices in dollars, appreciation as a fraction. */
export interface PropertyOverrides {
  offer?: number;
  appreciation?: number;
  /** Monthly HOA override; 0 means treat as no HOA. Omit to use the listing. */
  hoa?: number;
}
export const OVERRIDES_KEY = "propOverrides";

function zipOf(l: Listing): string | undefined {
  if (l.zip && /^\d{5}/.test(l.zip)) return l.zip.slice(0, 5);
  const m = l.address?.match(/\b(\d{5})(?:-\d{4})?\b(?!.*\b\d{5}\b)/);
  return m?.[1];
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** FEMA flood zone as one line: "Zone X, minimal" or "Zone AE, high risk" (bad tone). */
export function floodLine(f: LandCheck["flood"]): { text: string; tone: Tone } | undefined {
  if (!f) return undefined;
  const zone = (f.zone || "unknown").trim();
  if (f.floodway) return { text: `Zone ${zone}, floodway, high risk`, tone: "bad" };
  if (f.sfha) return { text: `Zone ${zone}, high risk`, tone: "bad" };
  if (/shaded|0\.2/i.test(f.subtype ?? "") || zone === "B") return { text: `Zone ${zone}, moderate risk`, tone: "warn" };
  return { text: `Zone ${zone}, minimal`, tone: "ok" };
}

/** Give the flood lookup this long before the UI says "unavailable" instead of "checking…". */
export const FLOOD_WAIT_MS = 30_000;

/** Flood always has a line: the zone, "checking…" while the lookup runs, or "unavailable" on error, timeout, or no data. */
export function floodOrPending(
  land: LandCheck | undefined,
  landPending: boolean,
  opts: { pendingSince?: number; now?: number } = {},
): { text: string; tone: Tone } {
  const found = floodLine(land?.flood);
  if (found) return found;
  const failed =
    land?.unavailable?.includes("flood zone") ||
    (land?.errors ?? []).some((e) => /flood/i.test(e));
  const waited = opts.pendingSince != null ? (opts.now ?? Date.now()) - opts.pendingSince : 0;
  if (landPending && !failed && waited < FLOOD_WAIT_MS) return { text: "checking…", tone: "muted" };
  return { text: "unavailable", tone: "muted" };
}

export function riskRows(land: LandCheck | undefined, landPending: boolean, slopePending: boolean, opts: { pendingSince?: number; now?: number } = {}): Row[] {
  const rows: Row[] = [{ id: "flood", label: "Flood zone", ...floodOrPending(land, landPending, opts) }];
  if (!land) return rows;
  if (land.slopePct != null) {
    const p = land.slopePct;
    rows.push({ id: "slope", label: "Slope", text: `${p.toFixed(1)}%${p >= 25 ? " (steep)" : p >= 15 ? " (moderate)" : ""}`, tone: p >= 25 ? "bad" : p >= 15 ? "warn" : "ok" });
  } else if (slopePending) rows.push({ id: "slope", label: "Slope", text: "checking…", tone: "muted" });
  const sites = (land.epaSites ?? []).slice().sort((a, b) => a.distanceMi - b.distanceMi);
  const near = sites[0];
  if (near && near.distanceMi <= 1) {
    const kind = near.kind === "npl" || near.kind === "superfund" ? "Superfund/NPL site" : near.kind === "rcra" ? "hazardous-waste handler" : "EPA site";
    rows.push({ id: "epa", label: "EPA sites", text: `${kind} ${near.distanceMi.toFixed(1)} mi away${sites.length > 1 ? ` (+${sites.length - 1} more nearby)` : ""}`, tone: near.kind === "npl" || near.kind === "superfund" ? "bad" : "warn" });
  } else if (!land.unavailable?.includes("EPA sites")) rows.push({ id: "epa", label: "EPA sites", text: "none within 1 mi", tone: "ok" });
  return rows;
}

export function signalRows(l: Listing): Row[] {
  const rows: Row[] = [];
  const cuts = l.priceCuts ?? [];
  if (cuts.length) {
    const total = cuts.reduce((s, c) => s + c.amount, 0);
    const pct = l.originalList && l.originalList > 0 ? ` (${((total / l.originalList) * 100).toFixed(0)}% off the original ${usd(l.originalList)})` : "";
    rows.push({ id: "cuts", label: "Price cuts", text: `${cuts.length} cut${cuts.length > 1 ? "s" : ""}, ${usd(total)} total${pct}`, tone: "ok" });
  } else rows.push({ id: "cuts", label: "Price cuts", text: "none", tone: "muted" });
  if (l.daysOnMarket != null) {
    const d = l.daysOnMarket;
    rows.push({ id: "dom", label: "Days on market", text: `${d}${d >= 90 ? " (stale: room to negotiate)" : d <= 7 ? " (new)" : ""}`, tone: d >= 90 ? "ok" : "muted" });
  }
  if (l.zestimate && l.listPrice) {
    const gap = (l.zestimate - l.listPrice) / l.zestimate;
    const pct = `${Math.abs(gap * 100).toFixed(0)}%`;
    rows.push({
      id: "zest",
      label: "List vs Zestimate",
      text: Math.abs(gap) < 0.01 ? `at the Zestimate (${usd(l.zestimate)})` : gap > 0 ? `${pct} below the Zestimate (${usd(l.zestimate)})` : `${pct} above the Zestimate (${usd(l.zestimate)})`,
      tone: gap >= 0.05 ? "ok" : gap <= -0.05 ? "warn" : "muted",
    });
  }
  return rows;
}

export function analyzeProperty(
  state: PropertyState,
  assumptions: Partial<InvestAssumptions> | undefined,
  overrides?: PropertyOverrides,
  opts: { pendingSince?: number; now?: number } = {},
): PropertyView {
  const l = state.listing;
  const hoaOverride = overrides?.hoa;
  const hoaMonthly = hoaOverride != null && Number.isFinite(hoaOverride) ? Math.max(0, hoaOverride) : (l.hoaMonthly && l.hoaMonthly > 0 ? l.hoaMonthly : 0);
  const hoaSource: HoaSource = hoaOverride != null ? "override" : hoaMonthly > 0 ? "listing" : "none";
  const hoaUnknown = needsHoaWarning(l.homeType) && hoaMonthly <= 0 && hoaOverride == null;
  const invest = l.listPrice
    ? scoreInvest({
        listPrice: l.listPrice,
        rentZestimate: l.rentZestimate,
        unitRents: l.unitRents,
        units: l.units,
        acsRent: state.land?.acsRent,
        livingAreaSqft: l.livingAreaSqft,
        taxAnnual: l.taxAnnual,
        taxAssessedValue: l.taxAssessedValue,
        propertyTaxRate: l.propertyTaxRate,
        hoaMonthly,
        assumptions,
      })
    : undefined;
  const landPending = state.landState !== "done";
  const flood = floodOrPending(state.land, landPending, opts);
  const risks = riskRows(state.land, landPending, state.slopeState !== "done", opts);
  const returns = invest ? returnsView(l, invest, assumptions, overrides, hoaMonthly) : undefined;
  const rentWarning = invest
    ? unusualRentWarning({
        rent: invest.rent,
        price: invest.listPrice,
        sqft: l.livingAreaSqft,
        state: l.state,
        zip: l.zip,
        source: invest.rentSource,
        unitsUsed: invest.unitsUsed,
      })
    : undefined;
  const cashFlow = invest ? cashFlowDetails(invest, { hoaSource, hoaUnknown }) : undefined;
  return { listing: l, invest, risks, signals: signalRows(l), flood, landPending, returns, hoaMonthly, hoaSource, hoaUnknown, rentWarning, cashFlow };
}

function returnsView(l: Listing, inv: InvestResult, raw: Partial<InvestAssumptions> | undefined, overrides: PropertyOverrides | undefined, hoaMonthly: number): ReturnsView {
  const a = normalizeAssumptions(raw);
  const offerSet = !!(overrides?.offer && overrides.offer > 0);
  const price = offerSet ? overrides!.offer! : inv.listPrice;
  const apprOverride = overrides?.appreciation ?? a.appreciationOverride;
  const appreciation = appreciationFor(appreciationData as AppreciationData, zipOf(l), apprOverride);
  const scenarios = modelScenarios(
    {
      price,
      rentMonthly: inv.rent,
      taxAnnual: inv.taxMonthly * 12, // property tax follows the assessment, not the offer
      insuranceAnnual: price * a.insurancePct,
      vacancyPct: a.vacancyPct,
      managementPct: a.managementPct,
      maintenancePct: a.maintenancePct,
      hoaMonthly,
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
    { zestimate: l.zestimate, zestimateStart: a.zestimateStart },
  );
  return { scenarios, appreciation, purchasePrice: price, offerSet, holdYears: a.holdYears };
}

export const money = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : usd(n));
export const signedMoney = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : `${n < 0 ? "−" : n > 0 ? "+" : ""}$${Math.abs(Math.round(n)).toLocaleString("en-US")}`);
export const pctInt = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : `${n < 0 ? "−" : ""}${Math.abs(n * 100).toFixed(0)}%`);
export const pct1 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? "—" : `${n < 0 ? "−" : ""}${Math.abs(n * 100).toFixed(1)}%`);

export function renderCashFlowDetails(lines: CashFlowLine[] | undefined, open: boolean): string {
  if (!lines?.length) return "";
  const rows = lines
    .map((r) => {
      const note = r.note ? `<span class="s">${escDetail(r.note)}</span>` : "";
      return `<div class="cf-row ${r.kind ?? ""}"><span class="l">${escDetail(r.label)}</span><span class="v">${escDetail(r.value)}</span>${note}</div>`;
    })
    .join("");
  return `<details class="cf-details" ${open ? "open" : ""}><summary>Cash flow details</summary><div class="cf-body">${rows}</div></details>`;
}
function escDetail(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
