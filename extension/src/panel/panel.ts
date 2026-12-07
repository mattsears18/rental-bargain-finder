/**
 * Side panel: the one property open in the active Zillow tab, rent-to-price first. Nothing else lives here: no lists,
 * no search results, no saved listings.
 */
import { CF_DETAILS_KEY, DEFAULT_ASSUMPTIONS, ONE_PCT_LABEL, normalizeAssumptions, type InvestAssumptions, type InvestResult } from "../lib/invest";
import { emptyScan, type ScanRow, type ScanState } from "../lib/scan";
import { analyzeProperty, curKey, money, OVERRIDES_KEY, pct1, pctInt, renderCashFlowDetails, signedMoney, type PropertyOverrides, type PropertyState, type PropertyView, type ReturnsView, type Row } from "../lib/property";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

let tabId: number | undefined;
let assumptions: InvestAssumptions = { ...DEFAULT_ASSUMPTIONS };
let state: PropertyState | undefined;
let overrides: Record<string, PropertyOverrides> = {};
let landWaitStarted = 0;
let landWaitKey = "";
const analyze = () => {
  if (!state) return undefined;
  if (state.listing.key !== landWaitKey) { landWaitKey = state.listing.key; landWaitStarted = Date.now(); }
  const pendingSince = state.landState === "done" ? undefined : landWaitStarted || Date.now();
  return analyzeProperty(state, assumptions, overrides[state.listing.key], { pendingSince, now: Date.now() });
};

type NumKey = Exclude<keyof InvestAssumptions, "appreciationOverride" | "zestimateStart" | "searchFilterOn" | "showNoRent" | "minRentRatio">;
type Field = { key: NumKey; label: string; unit: "%" | "$" | "yrs"; step: string };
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
  { key: "rentGrowth", label: "Rent growth (per year)", unit: "%", step: "0.5" },
  { key: "expenseGrowth", label: "Expense growth (per year)", unit: "%", step: "0.5" },
  { key: "sellingCostPct", label: "Selling costs (of sale price)", unit: "%", step: "0.5" },
  { key: "holdYears", label: "Hold period", unit: "yrs", step: "1" },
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
}

async function saveOverrides() {
  if (!state) return;
  const offer = Number(el<HTMLInputElement>("offer").value);
  const appr = el<HTMLInputElement>("appr").value.trim();
  const hoaRaw = el<HTMLInputElement>("hoa").value.trim();
  const next: PropertyOverrides = {};
  if (Number.isFinite(offer) && offer > 0) next.offer = offer;
  if (appr !== "" && Number.isFinite(Number(appr))) next.appreciation = Number(appr) / 100;
  if (hoaRaw !== "" && Number.isFinite(Number(hoaRaw))) next.hoa = Math.max(0, Number(hoaRaw));
  if (next.offer == null && next.appreciation == null && next.hoa == null) delete overrides[state.listing.key];
  else overrides[state.listing.key] = next;
  await chrome.storage.local.set({ [OVERRIDES_KEY]: overrides });
}

let cfDetailsOpen = false;
void chrome.storage.local.get(CF_DETAILS_KEY).then((r) => { cfDetailsOpen = r[CF_DETAILS_KEY] === true; }).catch(() => undefined);

function paintCfDetails(view: PropertyView) {
  const wrap = el("cf-details-wrap");
  wrap.innerHTML = renderCashFlowDetails(view.cashFlow, cfDetailsOpen);
  const d = wrap.querySelector("details.cf-details") as HTMLDetailsElement | null;
  if (!d) return;
  d.addEventListener("toggle", () => {
    cfDetailsOpen = d.open;
    void chrome.storage.local.set({ [CF_DETAILS_KEY]: cfDetailsOpen }).catch(() => undefined);
  });
}

const SCEN: { key: "conservative" | "expected" | "optimistic"; label: string }[] = [
  { key: "conservative", label: "Conservative" },
  { key: "expected", label: "Expected" },
  { key: "optimistic", label: "Optimistic" },
];

function renderHold(r: ReturnsView | undefined, st: PropertyState) {
  const sec = el("hold");
  sec.hidden = !r;
  if (!r) return;
  const { conservative, expected, optimistic } = r.scenarios;
  el("hold-title").textContent = `${r.holdYears}-year hold`;
  el("irr-label").textContent = `${r.holdYears}-yr IRR (expected)`;
  const irr = el("irr");
  irr.textContent = pct1(expected.irr);
  irr.className = `irr ${(expected.irr ?? 0) < 0 ? "neg" : ""}`;
  el("irr-range").innerHTML = `<b>${pct1(conservative.irr)}</b> conservative<br /><b>${pct1(optimistic.irr)}</b> optimistic`;
  el("hold-stats").innerHTML = [
    stat("Total profit", signedMoney(expected.profit), { tone: expected.profit >= 0 ? "pos" : "neg", sub: `${signedMoney(conservative.profit)} to ${signedMoney(optimistic.profit)}` }),
    stat("Equity multiple", `${(expected.equityMultiple ?? 0).toFixed(2)}x`, { sub: `${(conservative.equityMultiple ?? 0).toFixed(2)}x to ${(optimistic.equityMultiple ?? 0).toFixed(2)}x` }),
    stat("Avg cash-on-cash / yr", pct1(expected.avgCashOnCash)),
    stat("Cash invested", money(expected.cashInvested), { sub: `${money(expected.downPayment)} down + ${money(expected.closing)} closing` }),
  ].join("");
  const s = expected.split;
  const parts = [
    { cls: "seg-cf", label: "Cash flow", v: s.cashFlow },
    { cls: "seg-pay", label: "Loan paydown", v: s.paydown },
    { cls: "seg-app", label: "Appreciation", v: s.appreciation },
  ];
  const total = parts.reduce((a, p) => a + Math.max(0, p.v), 0) || 1;
  el("split-bar").innerHTML = parts.map((p) => `<span class="${p.cls}" style="width:${(Math.max(0, p.v) / total) * 100}%" title="${esc(p.label)}: ${signedMoney(p.v)}"></span>`).join("");
  el("split-legend").innerHTML =
    parts.map((p) => `<li><i class="${p.cls}"></i>${esc(p.label)} ${signedMoney(p.v)}</li>`).join("") +
    `<li class="muted">less closing + selling costs −${money(s.costs).replace("$", "$")}</li>`;
  el("scenarios").innerHTML =
    `<thead><tr><th></th><th>Apprec.</th><th>IRR</th><th>Profit</th><th>Multiple</th></tr></thead><tbody>` +
    SCEN.map(({ key, label }) => {
      const x = r.scenarios[key];
      return `<tr class="${key === "expected" ? "cur" : ""}"><td>${label}${x.instantEquity > 0 ? ` <span class="muted" title="Starts from the Zestimate: ${money(x.instantEquity)} instant equity">+eq</span>` : ""}</td><td>${pct1(x.appreciation)}</td><td>${pct1(x.irr)}</td><td>${signedMoney(x.profit)}</td><td>${(x.equityMultiple ?? 0).toFixed(2)}x</td></tr>`;
    }).join("") +
    `</tbody>`;
  el("years").innerHTML =
    `<thead><tr><th>Yr</th><th>Rent</th><th>Cash flow</th><th>Loan</th><th>Value</th><th>Equity</th></tr></thead><tbody>` +
    expected.years.map((y) => `<tr><td>${y.year}</td><td>${money(y.rent)}</td><td>${signedMoney(y.cashFlow)}</td><td>${money(y.balance)}</td><td>${money(y.value)}</td><td>${money(y.equity)}</td></tr>`).join("") +
    `<tr><td colspan="6" class="muted">Sale in year ${r.holdYears}: ${money(expected.exit.value)} − ${money(expected.exit.selling)} selling costs − ${money(expected.exit.balance)} loan = ${money(expected.exit.netProceeds)} to you</td></tr></tbody>`;
  const key = st.listing.key;
  const ov = overrides[key];
  const offer = el<HTMLInputElement>("offer");
  const appr = el<HTMLInputElement>("appr");
  if (document.activeElement !== offer) offer.value = ov?.offer ? String(ov.offer) : "";
  offer.placeholder = money(st.listing.listPrice);
  if (document.activeElement !== appr) appr.value = ov?.appreciation != null ? String(+(ov.appreciation * 100).toFixed(3)) : "";
  appr.placeholder = `${(r.appreciation.expected * 100).toFixed(1)}`;
  const hoa = el<HTMLInputElement>("hoa");
  if (document.activeElement !== hoa) hoa.value = ov?.hoa != null ? String(ov.hoa) : "";
  el("appr-text").textContent = `${r.appreciation.text}. Scenarios: ${pct1(r.appreciation.conservative)} / ${pct1(r.appreciation.expected)} / ${pct1(r.appreciation.optimistic)} a year.`;
  el("hold-note").textContent = `Buy at ${money(r.purchasePrice)}${r.offerSet ? " (your offer)" : " (list)"}, rent and expenses grow, sell in year ${r.holdYears} after selling costs. A model, not a forecast.`;
  el("hold-reset").hidden = !(ov?.offer || ov?.appreciation != null || ov?.hoa != null);
}

function render(view: PropertyView | undefined, st: PropertyState | undefined) {
  el("empty").hidden = !!view;
  el("property").hidden = !view;
  paintPin(st);
  paintScan();
  if (!view) el<HTMLDetailsElement>("search-filter").open = true;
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
    paintCfDetails(view);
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
    el("cf-details-wrap").innerHTML = "";
    renderHold(undefined, st);
  }
  const warning = el("rent-warning");
  warning.hidden = !view.rentWarning;
  warning.textContent = view.rentWarning ?? "";
  const hoaLine = el("hoa-line");
  if (view.hoaMonthly > 0) {
    hoaLine.hidden = false;
    hoaLine.textContent = `HOA ${money(view.hoaMonthly)}/mo${view.hoaSource === "override" ? " (your override)" : ""}`;
  } else if (view.hoaUnknown) {
    hoaLine.hidden = false;
    hoaLine.textContent = "HOA unknown";
  } else {
    hoaLine.hidden = true;
    hoaLine.textContent = "";
  }
  const hoaInput = el<HTMLInputElement>("hoa");
  if (document.activeElement !== hoaInput && !view.returns) {
    const ov = overrides[st.listing.key];
    hoaInput.value = ov?.hoa != null ? String(ov.hoa) : "";
  }
  hoaInput.placeholder = l.hoaMonthly && l.hoaMonthly > 0 ? String(l.hoaMonthly) : view.hoaUnknown ? "unknown" : "0";
  const fl = el("flood");
  fl.textContent = `Flood: ${view.flood.text}`;
  fl.className = `flood ${view.flood.tone}`;
  renderHold(view.returns, st);
  el("risks").innerHTML = rowsHtml(view.risks);
  const unavailable = st.land?.unavailable ?? [];
  el("risk-note").textContent = unavailable.length ? `Could not check: ${unavailable.join(", ")}.` : "";
  el("retry").hidden = !(st.landState === "done" && unavailable.length);
  el("signals").innerHTML = rowsHtml(view.signals);
}

// ---------- scan all pages ----------
let scan: ScanState | undefined;
let scanTab: number | undefined;
let scanPainted = "";
const scanKey = (id: number) => `scan:${id}`;
const fmtMoney = (n: number | undefined) => (n == null ? "—" : `$${Math.round(n).toLocaleString("en-US")}`);
const RENT_LABEL: Record<string, string> = { zillow: "Zillow rent", "zillow-per-unit": "Zillow rent × units", acs: "census rent est.", "acs-per-unit": "census rent est. × units" };
const MAX_ROWS = 250;

function rowHtml(r: ScanRow): string {
  const cf = r.cashFlow;
  const facts = [r.beds != null ? `${r.beds} bd` : "", r.baths != null ? `${r.baths} ba` : "", r.sqft ? `${r.sqft.toLocaleString("en-US")} sqft` : ""].filter(Boolean).join(" · ");
  return `<li data-key="${esc(r.key)}"><div class="addr">${esc(r.address)}</div>
    <div class="nums"><span class="ratio">${r.ratioPct ?? "no rent est."}</span><span>${fmtMoney(r.price)}</span>${r.rent != null ? `<span>rent ${fmtMoney(r.rent)}${r.rentSource?.startsWith("acs") ? " (census)" : ""}</span>` : ""}${cf != null ? `<span class="${cf < 0 ? "neg" : ""}">${cf < 0 ? "−" : "+"}$${Math.abs(cf).toLocaleString("en-US")}/mo cash flow</span>` : ""}${r.hoa ? `<span>HOA ${fmtMoney(r.hoa)}</span>` : ""}${facts ? `<span class="muted">${esc(facts)}</span>` : ""}</div>
    <div class="acts"><button type="button" data-pin="${esc(r.key)}">Open here</button>${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">Zillow ↗</a>` : ""}</div></li>`;
}

function paintScan() {
  const sec = el("scan-section");
  if (!scan || state) { sec.hidden = true; return; } // a property (opened or picked from the list) takes the panel
  sec.hidden = false;
  const s = scan!;
  const busy = s.status === "running" || s.status === "estimating";
  const start = el<HTMLButtonElement>("scan-start");
  const restart = el<HTMLButtonElement>("scan-restart");
  start.className = busy ? "danger" : "primary";
  start.textContent = busy ? "Stop" : s.status === "done" ? "Rescan" : s.status === "idle" || s.status === "error" && !s.scanned ? "Scan all pages" : "Resume";
  start.dataset.act = busy ? "stop" : s.status === "done" ? "rescan" : s.status === "idle" || s.status === "error" && !s.scanned ? "start" : "resume";
  restart.hidden = !(s.status === "stopped" || s.status === "blocked" || (s.status === "error" && s.scanned > 0));
  const bar = el<HTMLProgressElement>("scan-bar");
  bar.hidden = !busy;
  bar.max = Math.max(1, s.totalPages || 20);
  bar.value = Math.min(bar.max, s.page + (s.status === "running" ? 1 : 0));
  const min = `${+(s.minRatio * 100).toFixed(2)}%`;
  const of = s.totalPages ? ` of ${s.totalPages}` : "";
  const when = s.fromCache && s.cachedAt ? ` · cached ${Math.max(1, Math.round((Date.now() - s.cachedAt) / 60000))} min ago` : "";
  const status =
    s.status === "running" ? `Scanning page ${Math.max(1, s.page + 1)}${of} · ${s.scanned} scanned · ${s.matched} matched (min ${min})`
    : s.status === "estimating" ? `${s.scanned} scanned · ${s.matched} matched so far (min ${min})`
    : s.status === "idle" ? `Minimum rent ratio ${min}. Change it under Search results below.`
    : `${s.status === "done" ? "Scanned" : s.status === "blocked" ? "Paused at" : "Stopped at"} ${s.status === "done" ? `${s.scanned} listings` : `page ${s.page}${of} (${s.scanned} listings)`} · ${s.matched} match min ${min}${s.noRent ? ` · ${s.noRent} with no rent estimate` : ""}${when}`;
  el("scan-status").textContent = status;
  const note = el("scan-note");
  note.hidden = !s.message;
  note.textContent = s.message ?? "";
  // The list is only rebuilt when it changed (the panel re-renders every couple of seconds).
  const sig = `${s.updatedAt}|${s.rows.length}|${s.status}`;
  if (sig === scanPainted) return;
  scanPainted = sig;
  const list = el("scan-list");
  list.innerHTML = s.rows.slice(0, MAX_ROWS).map(rowHtml).join("") + (s.rows.length > MAX_ROWS ? `<li class="muted small">Showing the best ${MAX_ROWS} of ${s.rows.length}. Raise the minimum ratio to narrow the list.</li>` : "");
}

function paintPin(st: PropertyState | undefined) {
  const pinned = !!st?.pinned;
  el("pin-bar").hidden = !pinned;
  if (pinned && st) {
    const a = el<HTMLAnchorElement>("pin-zillow");
    const u = st.listing.url;
    a.href = u ? (u.startsWith("http") ? u : `https://www.zillow.com${u}`) : "#";
    a.hidden = !u;
  }
}

async function loadScan(id: number) {
  if (scanTab !== id) {
    scanTab = id;
    scan = undefined;
    scanPainted = "";
    const got = await chrome.storage.session.get(scanKey(id)).catch(() => ({}) as Record<string, unknown>);
    scan = got[scanKey(id)] as ScanState | undefined;
    // ask the page to publish (and to pick up a cached scan of this search)
    const gone = () => { if (scanTab === id) { scan = undefined; paintScan(); } };
    chrome.tabs.sendMessage(id, { type: "SCAN_CMD", cmd: "state" }).then((r: { ok?: boolean } | undefined) => { if (!r?.ok) gone(); }).catch(gone);
  }
}

function scanCmd(cmd: string, extra: Record<string, unknown> = {}) {
  if (tabId != null) void chrome.tabs.sendMessage(tabId, { type: "SCAN_CMD", cmd, ...extra }).catch(() => undefined);
}

async function resolveTabId(): Promise<number | undefined> {
  const pinned = Number(new URLSearchParams(location.search).get("tab"));
  if (pinned) return pinned;
  try {
    const win = await chrome.windows.getCurrent();
    if (win.id != null) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      if (tab?.id != null) return tab.id;
    }
  } catch {
    // current window may be unavailable in some side-panel contexts
  }
  const [last] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (last?.id != null) return last.id;
  const [cur] = await chrome.tabs.query({ active: true, currentWindow: true });
  return cur?.id;
}

async function loadStateFor(id: number): Promise<PropertyState | undefined> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: "GET_STATE", tabId: id })) as { state?: PropertyState } | undefined;
    if (res?.state) return res.state;
  } catch {
    // service worker may still be starting
  }
  const got = await chrome.storage.session.get(curKey(id)).catch(() => ({}) as Record<string, unknown>);
  return got[curKey(id)] as PropertyState | undefined;
}

async function refresh() {
  // ?tab=<id> pins the panel to one tab (used by the end-to-end tests); normally it follows the active tab
  // in this window. Never clear a good state just because the side panel stole window focus.
  const id = await resolveTabId();
  if (id == null) {
    if (tabId != null) {
      const kept = await loadStateFor(tabId);
      if (kept) { state = kept; render(analyze(), state); }
    }
    return;
  }
  tabId = id;
  await loadScan(id);
  state = await loadStateFor(id);
  render(analyze(), state);
}

// ---------- assumptions ----------
function buildFields() {
  el("fields").innerHTML = FIELDS.map(
    (f) => `<label>${esc(f.label)} (${f.unit})<input type="number" inputmode="decimal" data-key="${f.key}" step="${f.step}" min="0" /></label>`,
  ).join("");
  for (const input of document.querySelectorAll<HTMLInputElement>("#fields input")) {
    input.addEventListener("change", () => void saveFields());
  }
  el("appr-global").addEventListener("change", () => void saveFields());
  el("zest-start").addEventListener("change", () => void saveFields());
  for (const id of ["filter-on", "min-ratio", "show-no-rent"]) {
    el(id).addEventListener("change", () => void saveFields());
  }
  el("offer").addEventListener("change", () => void saveOverrides());
  el("appr").addEventListener("change", () => void saveOverrides());
  el("hoa").addEventListener("change", () => void saveOverrides());
  el("hold-reset").addEventListener("click", () => {
    if (!state) return;
    delete overrides[state.listing.key];
    void chrome.storage.local.set({ [OVERRIDES_KEY]: overrides });
  });
}
function showFields() {
  const g = el<HTMLInputElement>("appr-global");
  if (document.activeElement !== g) g.value = assumptions.appreciationOverride == null ? "" : String(+(assumptions.appreciationOverride * 100).toFixed(3));
  el<HTMLSelectElement>("zest-start").value = assumptions.zestimateStart;
  el<HTMLInputElement>("filter-on").checked = assumptions.searchFilterOn;
  const min = el<HTMLInputElement>("min-ratio");
  if (document.activeElement !== min) min.value = String(+(assumptions.minRentRatio * 100).toFixed(3));
  el<HTMLInputElement>("show-no-rent").checked = assumptions.showNoRent;
  for (const input of document.querySelectorAll<HTMLInputElement>("#fields input")) {
    if (document.activeElement === input) continue;
    const f = FIELDS.find((x) => x.key === input.dataset.key)!;
    input.value = String(toUi(f, assumptions[f.key]));
  }
}
async function saveFields() {
  const next: Record<string, unknown> = { ...assumptions };
  const g = el<HTMLInputElement>("appr-global").value.trim();
  next.appreciationOverride = g !== "" && Number.isFinite(Number(g)) ? Number(g) / 100 : null;
  next.zestimateStart = el<HTMLSelectElement>("zest-start").value;
  next.searchFilterOn = el<HTMLInputElement>("filter-on").checked;
  next.showNoRent = el<HTMLInputElement>("show-no-rent").checked;
  const min = Number(el<HTMLInputElement>("min-ratio").value);
  if (Number.isFinite(min)) next.minRentRatio = min / 100;
  for (const input of document.querySelectorAll<HTMLInputElement>("#fields input")) {
    const f = FIELDS.find((x) => x.key === input.dataset.key)!;
    const n = Number(input.value);
    if (input.value.trim() !== "" && Number.isFinite(n)) next[f.key] = fromUi(f, n);
  }
  assumptions = normalizeAssumptions(next);
  await chrome.storage.local.set({ investSettings: assumptions });
  showFields();
  render(analyze(), state);
}

el("reset").addEventListener("click", async () => {
  assumptions = { ...DEFAULT_ASSUMPTIONS };
  await chrome.storage.local.set({ investSettings: assumptions });
  showFields();
  render(analyze(), state);
});
el("scan-start").addEventListener("click", (ev) => scanCmd((ev.currentTarget as HTMLElement).dataset.act ?? "start"));
el("scan-restart").addEventListener("click", () => scanCmd("rescan"));
el("scan-list").addEventListener("click", (ev) => {
  const key = (ev.target as HTMLElement).closest<HTMLElement>("[data-pin]")?.dataset.pin;
  if (key) scanCmd("pin", { key });
});
el("pin-back").addEventListener("click", () => {
  if (tabId == null) return;
  void chrome.runtime.sendMessage({ type: "UNPIN", tabId }).catch(() => undefined);
  state = undefined;
  render(undefined, undefined);
});
el("retry").addEventListener("click", () => {
  if (tabId != null) void chrome.runtime.sendMessage({ type: "RETRY_LAND", tabId }).catch(() => undefined);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.investSettings) {
    assumptions = normalizeAssumptions(changes.investSettings.newValue);
    showFields();
    render(analyze(), state);
  }
  if (area === "local" && changes[OVERRIDES_KEY]) {
    overrides = (changes[OVERRIDES_KEY].newValue as typeof overrides | undefined) ?? {};
    render(analyze(), state);
  }
  if (area === "session" && tabId != null && changes[scanKey(tabId)]) {
    scan = changes[scanKey(tabId)].newValue as ScanState | undefined;
    paintScan();
  }
  if (area === "session" && tabId != null && changes[curKey(tabId)]) {
    state = changes[curKey(tabId)].newValue as PropertyState | undefined;
    render(analyze(), state);
  }
});
chrome.tabs.onActivated.addListener(() => void refresh());
chrome.tabs.onUpdated.addListener((id, info) => {
  if (id === tabId && (info.status === "complete" || info.url)) {
    if (info.url) scanTab = undefined;
    void refresh();
  }
});
chrome.windows?.onFocusChanged.addListener(() => void refresh());
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "TAB_STATE" && typeof msg.tabId === "number" && (tabId == null || msg.tabId === tabId)) {
    tabId = msg.tabId;
    state = msg.state as PropertyState | undefined;
    render(analyze(), state);
  }
});
setInterval(() => void refresh(), 2000);

buildFields();
void chrome.storage.local.get(["investSettings", OVERRIDES_KEY]).then((r) => {
  assumptions = normalizeAssumptions(r.investSettings);
  overrides = (r[OVERRIDES_KEY] as typeof overrides | undefined) ?? {};
  showFields();
  return refresh();
});
