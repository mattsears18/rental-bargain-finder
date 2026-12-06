import type { Analysis } from "../background/sw";
import type { BargainScore, Listing } from "../lib/types";
import { parseImport, toCsv, toJson } from "../lib/export";
import { filtersFromZillowUrl } from "../lib/zillow-filters";
import { compareScores, displayBadge, isProvisional, QUICK_TOOLTIP, shortScoreLabel } from "../lib/score-label";
import { formatViewStatus, viewStats } from "../lib/work-queue";
import { progressFraction, progressMessage, type ProgressStats } from "./progress";
import {
  DEFAULT_FILTERS,
  SAVED_KEY,
  STALE_DAYS,
  TYPE_LABELS,
  ageLabel,
  citiesIn,
  cityOf,
  domNow,
  isStale,
  normalizeFilters,
  rankSaved,
  zipOfRecord,
  type Filters,
  type SavedListing,
  type SavedMap,
  type SortKey,
  type TypeKey,
} from "../lib/store";
import { DEFAULT_ASSUMPTIONS, ONE_PCT_LABEL, formatRatio, investSortValue, normalizeAssumptions, type InvestAssumptions } from "../lib/invest";

// Leaflet and leaflet.heat are loaded as globals from vendor scripts.
import type * as Leaflet from "leaflet";
declare const L: typeof Leaflet & { heatLayer: (pts: [number, number, number][], opts: object) => Leaflet.Layer };

function tone(score?: number) {
  if (score == null) return "";
  if (score >= 70) return "high";
  if (score >= 40) return "mid";
  return "low";
}

function money(n?: number) {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function fillDl(el: HTMLElement, rows: [string, string][]) {
  el.innerHTML = rows
    .filter(([, v]) => v && v !== "—")
    .map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`)
    .join("");
}

function render(analysis?: Analysis) {
  const main = document.getElementById("main")!;
  if (!analysis) {
    main.hidden = true;
    return;
  }
  main.hidden = false;
  const s = analysis.score;
  const ring = document.getElementById("ring")!;
  const scoring = !s && !analysis.scoreError && analysis.landState !== "done";
  const provisional = !!s && !(analysis.landState === "done" && analysis.slopeState !== "pending");
  ring.textContent = s ? shortScoreLabel(s.score, !provisional) : "—";
  ring.className = `ring ${scoring ? "pending" : `${provisional ? "prov" : tone(s?.score)}`}`;
  ring.title = provisional ? QUICK_TOOLTIP : "";
  const ringLabel = document.getElementById("ring-label")!;
  ringLabel.hidden = !provisional;
  document.getElementById("address")!.textContent = analysis.listing.address ?? "This listing";
  document.getElementById("confidence")!.textContent = s
    ? `${provisional ? "Quick score · price and expected value only · checks still running · " : ""}${s.confidence} confidence · ${analysis.compsCount ? `${analysis.compsCount} comps (${analysis.compsPrimary === "fayette-pva" ? "Fayette PVA sales" : "sold homes on this page"})` : "no nearby sale comps · based on Zestimate and area baseline"}`
    : analysis.scoreError ?? "Waiting for a score";
  document.getElementById("reason")!.textContent = s?.reason ?? "";
  const p = s?.parts.expected;
  fillDl(document.getElementById("price-dl")!, [
    ["List price", money(analysis.listing.listPrice)],
    ["Expected price", money(s?.expected)],
    [
      "Comps",
      p?.comps
        ? `${money(p.comps.value)} · ${p.comps.n} ${p.comps.unit === "perSqft" ? "$/sqft" : p.comps.unit === "perAcre" ? "$/acre" : "sales"}`
        : "—",
    ],
    ["Zestimate", money(p?.zestimate?.value ?? analysis.listing.zestimate)],
    ["Area baseline (ACS, trended)", money(p?.baseline?.value)],
    ["Gap", s ? `${(s.gap * 100).toFixed(1)}%` : "—"],
    ["Days on Zillow", analysis.listing.daysOnMarket != null ? String(analysis.listing.daysOnMarket) : "—"],
    ["Original list price", analysis.listing.originalList && analysis.listing.originalList !== analysis.listing.listPrice ? money(analysis.listing.originalList) : "—"],
    [
      "Price cuts",
      analysis.listing.priceCuts?.length
        ? analysis.listing.priceCuts.map((c) => `−${money(c.amount)}${c.date ? ` (${c.date})` : ""}`).join(", ")
        : "—",
    ],
    ...((s?.parts.penalties ?? []).map((x) => [x.label, String(x.points)]) as [string, string][]),
    ...((s?.parts.bonuses ?? []).map((x) => [x.label, `+${x.points}`]) as [string, string][]),
  ]);
  const land = analysis.land;
  const flood = land?.flood
    ? `${land.flood.zone}${land.flood.floodway ? " floodway" : land.flood.subtype ? ` · ${land.flood.subtype.toLowerCase()}` : ""}`
    : analysis.landState === "done" && land?.unavailable?.includes("flood zone")
      ? "Not available right now (FEMA)"
      : "—";
  fillDl(document.getElementById("land-dl")!, [
    ["Flood zone", flood],
    ["Soils / septic", land?.soil ? `${land.soil.septic}${land.soil.name ? ` · ${land.soil.name}` : ""}` : "—"],
    ["Slope", land?.slopePct != null ? `${land.slopePct.toFixed(1)}%${land.slopeSource ? ` · ${land.slopeSource}` : ""}` : "—"],
    [
      "EPA sites ≤ 0.5 mi",
      land?.epaSites?.length
        ? `${land.epaSites.slice(0, 3).map((e) => `${e.kind} ${e.distanceMi.toFixed(2)} mi`).join("; ")}${land.epaSites.length > 3 ? ` · +${land.epaSites.length - 3} more` : ""}`
        : "None found",
    ],
    [
      "Road frontage",
      land?.roadFrontage == null ? "—" : land.roadFrontage ? `Yes${land.roadName ? ` · ${land.roadName}` : ""}` : "No road touches the parcel",
    ],
  ]);
  const note = document.getElementById("land-note")!;
  const retry = document.getElementById("retry") as HTMLButtonElement;
  if (analysis.landState !== "done") {
    note.textContent = "Checking flood, soils and parcel…";
    retry.hidden = true;
  } else if (analysis.slopeState === "pending" && !land?.unavailable?.length) {
    note.textContent = "Checking slope…";
    retry.hidden = true;
  } else if (land?.unavailable?.length) {
    note.textContent = `Not available right now: ${land.unavailable.join(", ")}. The score ignores them.`;
    retry.hidden = false;
    retry.onclick = () => {
      retry.disabled = true;
      void chrome.runtime.sendMessage({ type: "RETRY_LAND", key: analysis.listing.key }).finally(() => (retry.disabled = false));
    };
  } else {
    note.textContent = "";
    retry.hidden = true;
  }
  const parcel = land?.parcel;
  fillDl(document.getElementById("parcel-dl")!, [
    ["County", parcel?.county ? parcel.county[0].toUpperCase() + parcel.county.slice(1) : "—"],
    ["Parcel ID", parcel?.id ?? "—"],
    ["Address", parcel?.address ?? "—"],
    ["Acres", parcel?.acres != null ? String(Number(parcel.acres.toFixed(3))) : "—"],
    ["Class", parcel?.propertyClass ?? "—"],
    ["Zoning", parcel?.zoning ?? "—"],
    ["Tax district", parcel?.taxDistrict ?? "—"],
  ]);
}

let lastFit = "";
let map: Leaflet.Map | undefined;
let pinLayer: Leaflet.LayerGroup | undefined;
let heatLayer: Leaflet.Layer | undefined;
const heatOn = () => (document.getElementById("heat") as HTMLInputElement).checked;

function colorFor(score?: number) {
  if (score == null) return "#888";
  if (score >= 70) return "#1b7a45";
  if (score >= 40) return "#c4a035";
  return "#a33b32";
}

function renderMap(
  listings: Listing[],
  scoreMap: ScoreMap,
  currentKey?: string,
) {
  const el = document.getElementById("map")!;
  if (!map) {
    map = L.map(el, { scrollWheelZoom: true });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
    }).addTo(map);
    L.Icon.Default.imagePath = "vendor/leaflet/images/";
  }
  pinLayer?.remove();
  heatLayer?.remove();
  const theMap = map;
  const pins = L.layerGroup();
  pinLayer = pins;
  const pts: [number, number, number][] = [];
  let scoredCount = 0;
  const bounds: Leaflet.LatLngExpression[] = [];
  for (const l of listings) {
    if (l.lat == null || l.lon == null) continue;
    const raw = scoreMap[l.key]?.score;
    const sc = raw != null && raw >= 0 ? raw : undefined;
    bounds.push([l.lat, l.lon]);
    if (sc != null) scoredCount++;
    const quick = isProvisional(scoreMap[l.key]);
    pts.push([l.lat, l.lon, sc != null ? Math.max(0.15, (quick ? sc * 0.4 : sc) / 100) : 0.15]);
    const m = L.circleMarker([l.lat, l.lon], {
      radius: l.key === currentKey ? 10 : 7,
      color: quick ? "#3c4043" : colorFor(sc),
      fillColor: quick ? "#fff" : colorFor(sc),
      fillOpacity: quick ? 0.12 : 0.85,
      weight: quick ? (l.key === currentKey ? 4 : 3) : l.key === currentKey ? 3 : 1,
      dashArray: quick ? "4 3" : undefined,
    });
    const hit = scoreMap[l.key];
    const scoreText = hit ? displayBadge({ badge: hit.badge || String(hit.score), score: hit.score, final: hit.final }) : "";
    m.bindPopup(
      `<strong>${l.url ? `<a href="${escapeHtml(l.url)}" target="_blank" rel="noreferrer">${escapeHtml(l.address ?? "Listing")}</a>` : escapeHtml(l.address ?? "Listing")}</strong><br>${l.listPrice ? l.listPrice.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }) : ""} ${escapeHtml(scoreText)}`,
    );
    pins.addLayer(m);
  }
  document.getElementById("map-count")!.textContent = `${bounds.length} plotted · ${scoredCount} scored`;
  pins.addTo(theMap);
  if (heatOn() && pts.length) {
    const heat = L.heatLayer(pts, {
      radius: 30,
      blur: 22,
      maxZoom: 15,
      max: 1,
      gradient: { 0.2: "#a33b32", 0.5: "#e0b23c", 0.8: "#2e9a5a", 1: "#0b6b36" },
    });
    heat.addTo(theMap);
    heatLayer = heat;
  }
  if (bounds.length) {
    const key = `${bounds.length}:${bounds[0]}`;
    if (key !== lastFit) {
      theMap.fitBounds(bounds as Leaflet.LatLngBoundsExpression, { padding: [20, 20], maxZoom: 15 });
      lastFit = key;
    }
  }
  setTimeout(() => map?.invalidateSize(), 80);
}


function renderProgress(stats?: ProgressStats, settled?: number, analysis?: Analysis) {
  const el = document.getElementById("progress")!;
  const text = document.getElementById("progress-text")!;
  const bar = document.getElementById("progress-bar") as HTMLElement;
  const msg = progressMessage({ stats, settled, current: analysis });
  el.hidden = !msg;
  text.textContent = msg;
  bar.style.width = `${Math.round(progressFraction({ stats, settled, current: analysis }) * 100)}%`;
}

function renderTop(listings: Listing[], scoreMap: ScoreMap, stats?: { total: number; scored: number; landDone: number }) {
  const status = document.getElementById("results-status")!;
  status.textContent = listings.length ? formatViewStatus(viewStats(listings.map((l) => scoreMap[l.key] ?? {}))) : "";
  const ranked = listings
    .filter((l) => (scoreMap[l.key]?.score ?? -1) >= 0)
    .sort((a, b) => {
      if (pageSort === "bargain") return compareScores(scoreMap[a.key], scoreMap[b.key]);
      const av = investSortValue(pageSort, scoreMap[a.key]);
      const bv = investSortValue(pageSort, scoreMap[b.key]);
      if (av == null && bv == null) return compareScores(scoreMap[a.key], scoreMap[b.key]);
      if (av == null) return 1;
      if (bv == null) return -1;
      return bv - av || compareScores(scoreMap[a.key], scoreMap[b.key]);
    })
    .slice(0, 8);
  syncSortButtons(".page-sort", pageSort);
  document.getElementById("top-list")!.innerHTML = ranked
    .map((l) => {
      const hit = scoreMap[l.key];
      const quick = isProvisional(hit);
      const ratio = hit.ratioPct && hit.ratioPct !== "—" ? hit.ratioPct : "";
      return `<li><span class="pill ${quick ? "prov" : tone(hit.score)}" title="${quick ? escapeHtml(QUICK_TOOLTIP) : ""}">${shortScoreLabel(hit.score, !quick)}</span>${quick ? ` <span class="tag quick" title="${escapeHtml(QUICK_TOOLTIP)}">Quick</span>` : ""} <a href="${l.url ?? "#"}" target="_blank" rel="noreferrer">${escapeHtml(l.address ?? "Listing")}</a> <span class="muted">${money(l.listPrice)}</span>${ratio ? ` <span class="tratio">${ratio}</span>` : ` <span class="muted">no rent est.</span>`}${hit.onePct ? ` <span class="tag ${hit.onePct}">${ONE_PCT_LABEL[hit.onePct as keyof typeof ONE_PCT_LABEL] ?? hit.onePct}</span>` : ""}</li>`;
    })
    .join("");
}

function escapeHtml(t: string) {
  return t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

type ScoreMap = Record<string, { badge: string; score: number; final?: boolean; investScore?: number; rent?: number; rentRatio?: number; ratioPct?: string; onePct?: string; cashFlow?: number }>;

// ---------- Top scored view ----------

let view: "page" | "top" = localStorage.getItem("bf-view") === "top" ? "top" : "page";
let filters: Filters = (() => {
  try {
    return normalizeFilters(JSON.parse(localStorage.getItem("bf-filters") ?? "{}"));
  } catch {
    return { ...DEFAULT_FILTERS };
  }
})();
let topLimit = 100;
let savedCache: SavedMap = {};
let pageSort: SortKey = "bargain";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function setView(next: "page" | "top") {
  view = next;
  localStorage.setItem("bf-view", next);
  void refresh();
}


function cashText(n?: number) {
  if (n == null || !Number.isFinite(n)) return "";
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}$${Math.abs(Math.round(n)).toLocaleString("en-US")}/mo`;
}

function ratioCell(ratioPct?: string, rentRatio?: number) {
  const s = ratioPct ?? formatRatio(rentRatio);
  return s && s !== "—" ? s : "";
}

function syncSortButtons(scope: string, sort: SortKey) {
  for (const btn of document.querySelectorAll<HTMLButtonElement>(scope)) {
    btn.setAttribute("aria-pressed", String(btn.dataset.sort === sort));
  }
}

function moneyShort(n: number) {
  return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
}

function gapText(gap: number) {
  const pct = Math.round(Math.abs(gap) * 100);
  return pct === 0 ? "at expected price" : gap > 0 ? `${pct}% under expected` : `${pct}% over expected`;
}

function detailLine(r: SavedListing, now: number): string {
  const dom = domNow(r, now);
  return [
    r.beds != null ? `${r.beds} bd` : "",
    r.baths != null ? `${r.baths} ba` : "",
    r.sqft ? `${r.sqft.toLocaleString("en-US")} sqft` : "",
    r.acres != null ? `${r.acres} ac` : "",
    dom != null ? `${dom} days on Zillow` : "",
    [cityOf(r), zipOfRecord(r)].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(" · ");
}

function rowHtml(r: SavedListing, now: number) {
  const stale = isStale(r, now);
  const tags = [
    !r.final ? `<span class="tag quick" title="${escapeHtml(QUICK_TOOLTIP)}">Quick</span>` : "",
    stale ? `<span class="tag">stale · ${ageLabel(r, now)}</span>` : "",
    r.status ? `<span class="tag">${escapeHtml(r.status.replace(/_/g, " ").toLowerCase())}</span>` : "",
    r.confidence === "low" ? `<span class="tag">low confidence</span>` : "",
    r.onePct ? `<span class="tag ${r.onePct}">${ONE_PCT_LABEL[r.onePct]}</span>` : "",
  ].join("");
  const ratio = ratioCell(r.ratioPct, r.rentRatio);
  const inv = r.investScore != null ? `<span class="invest-pill">Inv ${r.investScore}</span>` : "";
  return `<li class="trow${r.final ? "" : " prov"}${stale ? " stale" : ""}" data-key="${escapeHtml(r.key)}">
    <span class="pill ${r.final ? tone(r.score) : "prov"}" title="${r.final ? "" : escapeHtml(QUICK_TOOLTIP)}">${shortScoreLabel(r.score, r.final)}</span>
    <div>
      <a href="${escapeHtml(r.url)}" target="_blank" rel="noreferrer">${escapeHtml(r.address ?? "Listing")}</a>
      <div class="tmeta">${r.county === "fayette" ? "Fayette" : "Madison"} · ${TYPE_LABELS[r.type]} · ${moneyShort(r.price)}${ratio ? ` · <span class="tratio">${ratio}</span>` : ` · <span class="muted">no rent est.</span>`}${r.cashFlow != null ? ` · ${cashText(r.cashFlow)}` : ""} · ${gapText(r.gap)}${inv ? ` · ${inv}` : ""}</div>
      <div class="tdetail">${escapeHtml(detailLine(r, now))}</div>
      <div class="treason">${escapeHtml(r.reason)}</div>
      ${tags ? `<div class="tags">${tags}</div>` : ""}
    </div>
  </li>`;
}

function renderTopView() {
  const now = Date.now();
  const ranked = rankSaved(savedCache, filters, now);
  const shown = ranked.rows.slice(0, topLimit);
  el("top-count").textContent = ranked.total ? `(${ranked.total})` : "";
  const cityList = el("f-city-list");
  const cities = citiesIn(savedCache).slice(0, 60);
  if (cityList.dataset.sig !== cities.join("|")) {
    cityList.dataset.sig = cities.join("|");
    cityList.innerHTML = cities.map((c) => `<option value="${escapeHtml(c)}"></option>`).join("");
  }
  el("top-summary").textContent = ranked.total
    ? `Showing ${shown.length} of ${ranked.rows.length} matching · ${ranked.total} saved${ranked.hiddenStale ? ` · ${ranked.hiddenStale} stale hidden (not seen in ${STALE_DAYS}+ days)` : ""}`
    : "Nothing saved yet. Open a Zillow search for Fayette or Madison County and scores will collect here.";
  el("top-rows").innerHTML = shown.map((r) => rowHtml(r, now)).join("");
  const more = el<HTMLButtonElement>("top-more");
  more.hidden = ranked.rows.length <= topLimit;
  more.textContent = `Show ${Math.min(100, ranked.rows.length - topLimit)} more`;

  // Map of the listings currently shown (top N by score).
  const mapRows = shown.filter((r) => r.lat != null && r.lon != null);
  const listings: Listing[] = mapRows.map((r) => ({
    key: r.key,
    lat: r.lat,
    lon: r.lon,
    address: r.address,
    listPrice: r.price,
    url: r.url,
  }));
  const scoreMap: ScoreMap = Object.fromEntries(mapRows.map((r) => [r.key, { badge: String(r.score), score: r.score, final: r.final }]));
  el("map-wrap").hidden = !listings.length;
  if (listings.length) {
    renderMap(listings, scoreMap, undefined);
    el("map-count").textContent = `top ${listings.length} plotted`;
  }
}

function syncFilterControls() {
  const val = (id: string, v: string) => (el<HTMLInputElement | HTMLSelectElement>(id).value = v);
  const opt = (n?: number) => (n != null ? String(n) : "");
  val("f-county", filters.county);
  val("f-city", filters.city);
  val("f-zip", filters.zip);
  val("f-min", opt(filters.minPrice));
  val("f-max", opt(filters.maxPrice));
  val("f-beds", opt(filters.minBeds));
  val("f-baths", opt(filters.minBaths));
  val("f-lot-min", opt(filters.minLot));
  val("f-lot-max", opt(filters.maxLot));
  // A days value Zillow's dropdown does not have (e.g. 3) gets its own entry so it is shown, not silently dropped.
  const dom = el<HTMLSelectElement>("f-dom");
  if (filters.maxDom != null && ![...dom.options].some((o) => o.value === String(filters.maxDom))) dom.add(new Option(`${filters.maxDom} days`, String(filters.maxDom)));
  val("f-dom", opt(filters.maxDom));
  el<HTMLInputElement>("f-stale").checked = filters.showStale;
  const one = document.getElementById("f-onepct") as HTMLInputElement | null;
  if (one) one.checked = !!filters.onePctOnly;
  syncSortButtons("#top-view .sort-btn", filters.sort ?? "bargain");
  for (const box of document.querySelectorAll<HTMLInputElement>("#f-types input")) box.checked = filters.types.includes(box.value as TypeKey);
}

function filtersChanged() {
  topLimit = 100;
  localStorage.setItem("bf-filters", JSON.stringify(filters));
  syncSortButtons("#top-view .sort-btn", filters.sort ?? "bargain");
  renderTopView();
}

function initTopView() {
  const typeBox = el("f-types");
  for (const [k, label] of Object.entries(TYPE_LABELS) as [TypeKey, string][]) {
    if (k === "other") continue; // Zillow has no "other" type
    const lab = document.createElement("label");
    lab.innerHTML = `<input type="checkbox" id="f-type-${k}" value="${k}" /> ${escapeHtml(label)}`;
    typeBox.append(lab);
  }
  syncFilterControls();
  const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? undefined : Number(v));
  const on = (id: string, ev: string, fn: (t: HTMLInputElement & HTMLSelectElement) => void) =>
    el(id).addEventListener(ev, (e) => {
      fn(e.target as HTMLInputElement & HTMLSelectElement);
      filtersChanged();
    });
  on("f-county", "change", (t) => (filters.county = t.value as Filters["county"]));
  on("f-city", "input", (t) => (filters.city = t.value));
  on("f-zip", "input", (t) => (filters.zip = t.value));
  on("f-min", "input", (t) => (filters.minPrice = num(t.value)));
  on("f-max", "input", (t) => (filters.maxPrice = num(t.value)));
  on("f-beds", "change", (t) => (filters.minBeds = num(t.value)));
  on("f-baths", "change", (t) => (filters.minBaths = num(t.value)));
  on("f-lot-min", "input", (t) => (filters.minLot = num(t.value)));
  on("f-lot-max", "input", (t) => (filters.maxLot = num(t.value)));
  on("f-dom", "change", (t) => (filters.maxDom = num(t.value)));
  on("f-stale", "change", (t) => (filters.showStale = t.checked));
  const onePct = document.getElementById("f-onepct") as HTMLInputElement | null;
  onePct?.addEventListener("change", () => {
    filters.onePctOnly = onePct.checked;
    filtersChanged();
  });
  for (const btn of document.querySelectorAll<HTMLButtonElement>("#top-view .sort-btn")) {
    btn.addEventListener("click", () => {
      filters.sort = (btn.dataset.sort as SortKey) ?? "bargain";
      filtersChanged();
    });
  }
  for (const btn of document.querySelectorAll<HTMLButtonElement>(".page-sort")) {
    btn.addEventListener("click", () => {
      pageSort = (btn.dataset.sort as SortKey) ?? "bargain";
      void refresh();
    });
  }
  void initInvestSettings();
  typeBox.addEventListener("change", () => {
    filters.types = [...typeBox.querySelectorAll<HTMLInputElement>("input:checked")].map((b) => b.value as TypeKey);
    filtersChanged();
  });
  el("f-reset").addEventListener("click", () => {
    filters = { ...DEFAULT_FILTERS };
    el("match-note").textContent = "";
    syncFilterControls();
    filtersChanged();
  });
  el("match-zillow").addEventListener("click", () => void matchZillow());
  el("top-more").addEventListener("click", () => {
    topLimit += 100;
    renderTopView();
  });
  initDataTools();
  // Clearing deletes every saved listing and stored final score, so it takes two clicks.
  const clear = el<HTMLButtonElement>("clear-saved");
  let armed: number | undefined;
  clear.addEventListener("click", async () => {
    if (armed == null) {
      clear.textContent = "Click again to delete all saved listings";
      el("clear-note").textContent = "This cannot be undone.";
      armed = window.setTimeout(() => {
        armed = undefined;
        clear.textContent = "Clear saved listings…";
        el("clear-note").textContent = "";
      }, 6000);
      return;
    }
    clearTimeout(armed);
    armed = undefined;
    clear.textContent = "Clear saved listings…";
    await chrome.runtime.sendMessage({ type: "CLEAR_SAVED" }).catch(() => undefined);
    savedCache = {};
    el("clear-note").textContent = "Saved listings cleared.";
    renderTopView();
  });
  el("tab-page").addEventListener("click", () => setView("page"));
  el("tab-top").addEventListener("click", () => setView("top"));
}

function download(name: string, mime: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}


function pctInput(id: string, fraction: number) {
  el<HTMLInputElement>(id).value = String(Math.round(fraction * 1000) / 10);
}
function readPct(id: string, fallback: number) {
  const n = Number(el<HTMLInputElement>(id).value);
  return Number.isFinite(n) ? n / 100 : fallback;
}

async function initInvestSettings() {
  const box = document.getElementById("invest-settings");
  if (!box) return;
  const load = async () => {
    const res = await chrome.runtime.sendMessage({ type: "GET_INVEST_SETTINGS" }).catch(() => undefined);
    const a = normalizeAssumptions(res?.assumptions ?? DEFAULT_ASSUMPTIONS);
    pctInput("s-down", a.downPaymentPct);
    pctInput("s-rate", a.interestRate);
    el<HTMLInputElement>("s-years").value = String(a.loanYears);
    pctInput("s-vacancy", a.vacancyPct);
    pctInput("s-mgmt", a.managementPct);
    pctInput("s-maint", a.maintenancePct);
    pctInput("s-ins", a.insurancePct);
    pctInput("s-tax", a.taxRatePct);
  };
  await load();
  el("s-save").addEventListener("click", async () => {
    const assumptions: InvestAssumptions = normalizeAssumptions({
      downPaymentPct: readPct("s-down", DEFAULT_ASSUMPTIONS.downPaymentPct),
      interestRate: readPct("s-rate", DEFAULT_ASSUMPTIONS.interestRate),
      loanYears: Number(el<HTMLInputElement>("s-years").value) || 30,
      vacancyPct: readPct("s-vacancy", DEFAULT_ASSUMPTIONS.vacancyPct),
      managementPct: readPct("s-mgmt", DEFAULT_ASSUMPTIONS.managementPct),
      maintenancePct: readPct("s-maint", DEFAULT_ASSUMPTIONS.maintenancePct),
      insurancePct: readPct("s-ins", DEFAULT_ASSUMPTIONS.insurancePct),
      taxRatePct: readPct("s-tax", DEFAULT_ASSUMPTIONS.taxRatePct),
    });
    const res = await chrome.runtime.sendMessage({ type: "SET_INVEST_SETTINGS", assumptions }).catch(() => undefined);
    el("s-note").textContent = res?.ok ? "Saved. Investment scores and cash flow were recomputed." : "Could not save. Try reloading the extension.";
    if (res?.ok) void refresh();
  });
}

/** Export everything saved as CSV or JSON (a plain Blob download, no permissions), and merge a JSON file back in. */
function initDataTools() {
  const note = el("data-note");
  const stamp = () => new Date().toISOString().slice(0, 10);
  const exportAs = (kind: "csv" | "json") => {
    const rows = Object.values(savedCache);
    if (!rows.length) {
      note.textContent = "Nothing saved yet.";
      return;
    }
    if (kind === "csv") download(`bargain-finder-${stamp()}.csv`, "text/csv;charset=utf-8", toCsv(rows));
    else download(`bargain-finder-${stamp()}.json`, "application/json", toJson(rows));
    note.textContent = `Exported ${rows.length} listings as ${kind.toUpperCase()}.`;
  };
  el("export-csv").addEventListener("click", () => exportAs("csv"));
  el("export-json").addEventListener("click", () => exportAs("json"));
  const file = el<HTMLInputElement>("import-file");
  el("import-json").addEventListener("click", () => file.click());
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    file.value = "";
    if (!f) return;
    try {
      const { records, rejected } = parseImport(await f.text());
      if (!records.length) throw new Error("No usable listings in that file.");
      const res = await chrome.runtime.sendMessage({ type: "IMPORT_SAVED", records });
      if (!res?.ok) throw new Error("The extension did not respond. Reload it and try again.");
      note.textContent =
        `Imported ${records.length}: ${res.added} new, ${res.updated} updated, ${res.unchanged} unchanged` +
        (rejected ? `, ${rejected} skipped as invalid` : "") +
        (res.trimmed ? `, ${res.trimmed} oldest dropped at the size limit` : "") +
        `. ${res.total} saved.`;
      await refresh();
    } catch (e) {
      note.textContent = e instanceof Error ? e.message : String(e);
    }
  });
}

/** The Zillow search to read filters from: the active Zillow tab, else the most recently used one. */
async function zillowSearchUrl(): Promise<string | undefined> {
  try {
    const tabs = await chrome.tabs.query({ url: ["https://www.zillow.com/*", "https://zillow.com/*"] });
    const rank = (t: chrome.tabs.Tab) => (t.active ? 2 : 0) + (t.highlighted ? 1 : 0);
    const searches = tabs.filter((t) => filtersFromZillowUrl(t.url));
    searches.sort((a, b) => rank(b) - rank(a) || ((b as { lastAccessed?: number }).lastAccessed ?? 0) - ((a as { lastAccessed?: number }).lastAccessed ?? 0));
    if (searches[0]?.url) return searches[0].url;
  } catch {
    // no tabs access: fall through to the last page the content script reported
  }
  const snap = (await chrome.storage.local.get("snapshot")).snapshot as { url?: string } | undefined;
  return snap?.url;
}

async function matchZillow() {
  const note = el("match-note");
  const match = filtersFromZillowUrl(await zillowSearchUrl());
  if (!match) {
    note.textContent = "Open a Zillow search page first, then try again.";
    return;
  }
  filters = { ...match.filters, showStale: filters.showStale };
  syncFilterControls();
  filtersChanged();
  note.textContent = `Copied: ${match.copied.join("; ")}.${match.ignored.length ? ` Not copied: ${match.ignored.join("; ")}.` : ""}`;
}

async function refresh() {
  const stored = await chrome.storage.local.get(["latest", "scores", "snapshot", "stats", SAVED_KEY]);
  savedCache = (stored[SAVED_KEY] as SavedMap | undefined) ?? {};
  el("tab-page").setAttribute("aria-selected", String(view === "page"));
  el("tab-top").setAttribute("aria-selected", String(view === "top"));
  const res = await chrome.runtime.sendMessage({ type: "GET_RESULTS" }).catch(() => undefined);
  const stats = (res?.stats ?? stored.stats) as ProgressStats | undefined;
  const listings: Listing[] = (res?.results?.length ? res.results : stored.snapshot?.results) ?? [];
  const scoreMap = (res?.scores ?? stored.scores ?? {}) as ScoreMap;
  const currentKey: string | undefined = res?.currentKey ?? stored.snapshot?.current?.key;
  const latest = (currentKey ? (stored.latest as Analysis | undefined) : undefined) ?? undefined;
  const settled = listings.length ? listings.filter((l) => scoreMap[l.key] != null).length : undefined;
  renderProgress(stats, settled, latest);

  el("top-view").hidden = view !== "top";
  if (view === "top") {
    el("empty").hidden = true;
    el("results").hidden = true;
    el("main").hidden = true;
    renderTopView();
    return;
  }
  el("top-count").textContent = Object.keys(savedCache).length ? `(${Object.keys(savedCache).length})` : "";
  const hasAnything = listings.length > 0 || !!latest;
  el("empty").hidden = hasAnything;
  el("map-wrap").hidden = !hasAnything;
  el("results").hidden = !(listings.length > 1);
  render(latest);
  renderTop(listings, scoreMap, stats);
  if (hasAnything) renderMap(listings, scoreMap, currentKey);
}

document.getElementById("heat")?.addEventListener("change", () => void refresh());
let refreshTimer: number | undefined;
const WATCHED = new Set(["latest", "scores", "snapshot", "stats", SAVED_KEY]);
chrome.storage.onChanged.addListener((changes) => {
  if (!Object.keys(changes).some((k) => WATCHED.has(k))) return; // the land-data cache writes many other keys
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => void refresh(), view === "top" ? 1200 : 300);
});
initTopView();
void refresh();
