import type { Analysis } from "../background/sw";
import type { BargainScore, Listing } from "../lib/types";
import { progressFraction, progressMessage, type ProgressStats } from "./progress";

// Leaflet and leaflet.heat are loaded as globals from vendor scripts.
declare const L: any;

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
  ring.textContent = s ? String(s.score) : "—";
  ring.className = `ring ${scoring ? "pending" : tone(s?.score)}`;
  document.getElementById("address")!.textContent = analysis.listing.address ?? "This listing";
  document.getElementById("confidence")!.textContent = s
    ? `${s.confidence} confidence · ${analysis.compsCount ? `${analysis.compsCount} comps (${analysis.compsPrimary === "fayette-pva" ? "Fayette PVA sales" : "sold homes on this page"})` : "no nearby sale comps · based on Zestimate and area baseline"}`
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
let map: L.Map | undefined;
let pinLayer: L.LayerGroup | undefined;
let heatLayer: L.Layer | undefined;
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
  pinLayer = L.layerGroup();
  const pts: [number, number, number][] = [];
  let scoredCount = 0;
  const bounds: L.LatLngExpression[] = [];
  for (const l of listings) {
    if (l.lat == null || l.lon == null) continue;
    const raw = scoreMap[l.key]?.score;
    const sc = raw != null && raw >= 0 ? raw : undefined;
    bounds.push([l.lat, l.lon]);
    if (sc != null) scoredCount++;
    pts.push([l.lat, l.lon, sc != null ? Math.max(0.15, sc / 100) : 0.15]);
    const m = L.circleMarker([l.lat, l.lon], {
      radius: l.key === currentKey ? 10 : 7,
      color: colorFor(sc),
      fillColor: colorFor(sc),
      fillOpacity: 0.85,
      weight: l.key === currentKey ? 3 : 1,
    });
    m.bindPopup(
      `<strong>${l.address ?? "Listing"}</strong><br>${l.listPrice ? l.listPrice.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }) : ""} ${scoreMap[l.key]?.badge ?? ""}`,
    );
    pinLayer.addLayer(m);
  }
  document.getElementById("map-count")!.textContent = `${bounds.length} plotted · ${scoredCount} scored`;
  pinLayer.addTo(map);
  if (heatOn() && pts.length) {
    heatLayer = L.heatLayer(pts, {
      radius: 30,
      blur: 22,
      maxZoom: 15,
      max: 1,
      gradient: { 0.2: "#a33b32", 0.5: "#e0b23c", 0.8: "#2e9a5a", 1: "#0b6b36" },
    });
    heatLayer.addTo(map);
  }
  if (bounds.length) {
    const key = `${bounds.length}:${bounds[0]}`;
    if (key !== lastFit) {
      map.fitBounds(bounds as L.LatLngBoundsExpression, { padding: [20, 20], maxZoom: 15 });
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
  status.textContent = stats
    ? `${stats.total} listings in view · ${stats.scored} scored · land checks done for ${stats.landDone}`
    : "";
  const ranked = listings
    .filter((l) => (scoreMap[l.key]?.score ?? -1) >= 0)
    .sort((a, b) => scoreMap[b.key].score - scoreMap[a.key].score)
    .slice(0, 8);
  document.getElementById("top-list")!.innerHTML = ranked
    .map(
      (l) =>
        `<li><span class="pill ${tone(scoreMap[l.key].score)}">${scoreMap[l.key].score}</span> <a href="${l.url ?? "#"}" target="_blank" rel="noreferrer">${escapeHtml(l.address ?? "Listing")}</a> <span class="muted">${money(l.listPrice)}</span></li>`,
    )
    .join("");
}

function escapeHtml(t: string) {
  return t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

type ScoreMap = Record<string, { badge: string; score: number }>;

async function refresh() {
  const stored = await chrome.storage.local.get(["latest", "scores", "snapshot", "stats"]);
  const res = await chrome.runtime.sendMessage({ type: "GET_RESULTS" }).catch(() => undefined);
  const listings: Listing[] = (res?.results?.length ? res.results : stored.snapshot?.results) ?? [];
  const scoreMap = (res?.scores ?? stored.scores ?? {}) as ScoreMap;
  const currentKey: string | undefined = res?.currentKey ?? stored.snapshot?.current?.key;
  const latest = (currentKey ? (stored.latest as Analysis | undefined) : undefined) ?? undefined;
  const hasAnything = listings.length > 0 || !!latest;
  document.getElementById("empty")!.hidden = hasAnything;
  document.getElementById("map-wrap")!.hidden = !hasAnything;
  document.getElementById("results")!.hidden = !(listings.length > 1);
  const stats = (res?.stats ?? stored.stats) as ProgressStats | undefined;
  const settled = listings.length ? listings.filter((l) => scoreMap[l.key] != null).length : undefined;
  render(latest);
  renderProgress(stats, settled, latest);
  renderTop(listings, scoreMap, stats);
  if (hasAnything) renderMap(listings, scoreMap, currentKey);
}

document.getElementById("heat")?.addEventListener("change", () => void refresh());
let refreshTimer: number | undefined;
chrome.storage.onChanged.addListener(() => {
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => void refresh(), 300);
});
void refresh();
