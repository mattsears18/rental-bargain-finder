/**
 * Side panel: the one property open in the active Zillow tab, rent-to-price first. Nothing else lives here: no lists,
 * no search results, no saved listings.
 */
import { DEFAULT_ASSUMPTIONS, ONE_PCT_LABEL, normalizeAssumptions, type InvestAssumptions, type InvestResult } from "../lib/invest";
import { analyzeProperty, curKey, money, pct1, signedMoney, type PropertyState, type PropertyView, type Row } from "../lib/property";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

let tabId: number | undefined;
let assumptions: InvestAssumptions = { ...DEFAULT_ASSUMPTIONS };
let state: PropertyState | undefined;

type Field = { key: keyof InvestAssumptions; label: string; unit: "%" | "$" | "yrs"; step: string };
const FIELDS: Field[] = [
  { key: "downPaymentPct", label: "Down payment", unit: "%", step: "1" },
  { key: "interestRate", label: "Interest rate", unit: "%", step: "0.125" },
  { key: "loanYears", label: "Loan term", unit: "yrs", step: "1" },
  { key: "closingPct", label: "Closing costs", unit: "%", step: "0.5" },
  { key: "taxRatePct", label: "Property tax (if not on listing)", unit: "%", step: "0.05" },
  { key: "insurancePct", label: "Insurance (per year, of price)", unit: "%", step: "0.05" },
  { key: "vacancyPct", label: "Vacancy (of rent)", unit: "%", step: "1" },
  { key: "managementPct", label: "Management (of rent)", unit: "%", step: "1" },
  { key: "maintenancePct", label: "Maintenance + capex (of rent)", unit: "%", step: "1" },
  { key: "targetCashFlow", label: "Target cash flow / mo", unit: "$", step: "25" },
];
const toUi = (f: Field, v: number) => (f.unit === "%" ? +(v * 100).toFixed(3) : v);
const fromUi = (f: Field, v: number) => (f.unit === "%" ? v / 100 : v);

function stat(k: string, v: string, opts: { tone?: "pos" | "neg"; sub?: string } = {}) {
  return `<div class="stat"><div class="k">${esc(k)}</div><div class="v ${opts.tone ?? ""}">${esc(v)}</div>${opts.sub ? `<div class="s">${esc(opts.sub)}</div>` : ""}</div>`;
}

function rowsHtml(rows: Row[]) {
  return rows.map((r) => `<li class="${r.tone}"><span class="l">${esc(r.label)}</span><span class="t">${esc(r.text)}</span></li>`).join("");
}

function renderStats(inv: InvestResult) {
  const cf = inv.cashFlow;
  el("stats").innerHTML = [
    stat("Monthly cash flow", `${signedMoney(cf)}/mo`, { tone: cf >= 0 ? "pos" : "neg" }),
    stat("Cash-on-cash", pct1(inv.cashOnCash), { tone: (inv.cashOnCash ?? 0) >= 0 ? "pos" : "neg" }),
    stat("Cap rate", pct1(inv.capRate)),
    stat("Gross yield", pct1(inv.grossYield)),
    stat("GRM", inv.grm.toFixed(1), { sub: "price ÷ annual rent" }),
    stat("Price / sqft", inv.pricePerSqft != null ? money(inv.pricePerSqft) : "—"),
    ...(inv.pricePerUnit != null ? [stat("Price / unit", money(inv.pricePerUnit), { sub: `${inv.unitsUsed} units` })] : []),
    stat("Cash needed", money(inv.cashNeeded), { sub: `${money(inv.downPayment)} down + ${money(inv.closingCosts)} closing` }),
  ].join("");
  const target = `${money(inv.targetCashFlow)}/mo`;
  const gap1 = inv.maxOffer1Pct - inv.listPrice;
  el("offers").innerHTML = [
    stat("To hit 1%", money(inv.maxOffer1Pct), { sub: gap1 >= 0 ? "list price already meets it" : `${money(-gap1)} below list` }),
    stat(`For ${target} cash flow`, inv.maxOfferTargetCf != null ? money(inv.maxOfferTargetCf) : "No price works", {
      sub: inv.maxOfferTargetCf != null ? (inv.maxOfferTargetCf >= inv.listPrice ? "list price already meets it" : `${money(inv.listPrice - inv.maxOfferTargetCf)} below list`) : "at this rent and these assumptions",
    }),
  ].join("");
  const line = (k: string, v: number, neg = true) => `<dt>${esc(k)}</dt><dd>${neg ? "−" : ""}${money(Math.abs(v))}</dd>`;
  el("breakdown").innerHTML =
    `<dt>Rent</dt><dd>${money(inv.rent)}</dd>` +
    line("Property tax", inv.taxMonthly) +
    line("Insurance", inv.insuranceMonthly) +
    line("Vacancy", inv.vacancyMonthly) +
    line("Management", inv.managementMonthly) +
    line("Maintenance + capex", inv.maintenanceMonthly) +
    line("Mortgage (P&I)", inv.debtMonthly) +
    `<dt class="total">Cash flow</dt><dd class="total">${signedMoney(inv.cashFlow)}</dd>`;
}

function render(view: PropertyView | undefined, st: PropertyState | undefined) {
  el("empty").hidden = !!view;
  el("property").hidden = !view;
  if (!view || !st) {
    el("address").textContent = "Rental numbers for the listing you have open";
    return;
  }
  const l = view.listing;
  el("address").textContent = l.address ?? "Open listing";
  const inv = view.invest;
  const hero = el("hero");
  hero.dataset.state = inv ? inv.onePct : "none";
  el("list-price").textContent = money(l.listPrice);
  if (inv) {
    el("ratio").textContent = inv.ratioPct;
    const tag = el("onepct");
    tag.textContent = ONE_PCT_LABEL[inv.onePct];
    tag.className = `tag ${inv.onePct}`;
    el("grade").textContent = `Grade ${inv.grade}`;
    el("rent").textContent = `${money(inv.rent)}/mo`;
    el("rent-source").textContent = ` ${inv.rentSourceLabel}${inv.unitsUsed > 1 ? `, ${inv.unitsUsed} units` : ""}`;
    const note = el("rent-note");
    note.hidden = inv.confidence !== "low";
    note.textContent = "Low confidence: Zillow has no rent estimate for this home, so this uses the census-tract median rent.";
    el("stats-section").hidden = false;
    renderStats(inv);
  } else {
    el("ratio").textContent = "—";
    const tag = el("onepct");
    tag.textContent = view.landPending ? "Looking up rent…" : "No rent estimate";
    tag.className = "tag";
    el("grade").textContent = "";
    el("rent").textContent = "—";
    el("rent-source").textContent = "";
    const note = el("rent-note");
    note.hidden = view.landPending;
    note.textContent = l.listPrice ? "Zillow shows no Rent Zestimate or unit rents for this listing, so there is no rent ratio." : "No list price on this page.";
    el("stats-section").hidden = true;
  }
  const fl = el("flood");
  fl.textContent = `Flood: ${view.flood.text}`;
  fl.className = `flood ${view.flood.tone}`;
  el("risks").innerHTML = rowsHtml(view.risks);
  const unavailable = st.land?.unavailable ?? [];
  el("risk-note").textContent = unavailable.length ? `Could not check: ${unavailable.join(", ")}.` : "";
  el("retry").hidden = !(st.landState === "done" && unavailable.length);
  el("signals").innerHTML = rowsHtml(view.signals);
}

async function refresh() {
  // ?tab=<id> pins the panel to one tab (used by the end-to-end tests); normally it follows the active tab.
  const pinned = Number(new URLSearchParams(location.search).get("tab"));
  const [tab] = pinned ? [{ id: pinned }] : await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  tabId = tab?.id;
  state = undefined;
  if (tabId != null) {
    const got = await chrome.storage.session.get(curKey(tabId)).catch(() => ({}) as Record<string, unknown>);
    state = got[curKey(tabId)] as PropertyState | undefined;
  }
  render(state ? analyzeProperty(state, assumptions) : undefined, state);
}

// ---------- assumptions ----------
function buildFields() {
  el("fields").innerHTML = FIELDS.map(
    (f) => `<label>${esc(f.label)} (${f.unit})<input type="number" inputmode="decimal" data-key="${f.key}" step="${f.step}" min="0" /></label>`,
  ).join("");
  for (const input of document.querySelectorAll<HTMLInputElement>("#fields input")) {
    input.addEventListener("change", () => void saveFields());
  }
}
function showFields() {
  for (const input of document.querySelectorAll<HTMLInputElement>("#fields input")) {
    if (document.activeElement === input) continue;
    const f = FIELDS.find((x) => x.key === input.dataset.key)!;
    input.value = String(toUi(f, assumptions[f.key]));
  }
}
async function saveFields() {
  const next: Record<string, number> = { ...assumptions };
  for (const input of document.querySelectorAll<HTMLInputElement>("#fields input")) {
    const f = FIELDS.find((x) => x.key === input.dataset.key)!;
    const n = Number(input.value);
    if (input.value.trim() !== "" && Number.isFinite(n)) next[f.key] = fromUi(f, n);
  }
  assumptions = normalizeAssumptions(next);
  await chrome.storage.local.set({ investSettings: assumptions });
  showFields();
  render(state ? analyzeProperty(state, assumptions) : undefined, state);
}

el("reset").addEventListener("click", async () => {
  assumptions = { ...DEFAULT_ASSUMPTIONS };
  await chrome.storage.local.set({ investSettings: assumptions });
  showFields();
  render(state ? analyzeProperty(state, assumptions) : undefined, state);
});
el("retry").addEventListener("click", () => {
  if (tabId != null) void chrome.runtime.sendMessage({ type: "RETRY_LAND", tabId }).catch(() => undefined);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.investSettings) {
    assumptions = normalizeAssumptions(changes.investSettings.newValue);
    showFields();
    render(state ? analyzeProperty(state, assumptions) : undefined, state);
  }
  if (area === "session" && tabId != null && changes[curKey(tabId)]) {
    state = changes[curKey(tabId)].newValue as PropertyState | undefined;
    render(state ? analyzeProperty(state, assumptions) : undefined, state);
  }
});
chrome.tabs.onActivated.addListener(() => void refresh());
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tabId && (info.status === "complete" || info.url)) void refresh();
});
chrome.windows?.onFocusChanged.addListener(() => void refresh());

buildFields();
void chrome.storage.local.get("investSettings").then((r) => {
  assumptions = normalizeAssumptions(r.investSettings);
  showFields();
  return refresh();
});
