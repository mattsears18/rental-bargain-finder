import type { Analysis } from "../background/sw";
import type { BargainScore, Listing } from "../lib/types";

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
  const empty = document.getElementById("empty")!;
  const main = document.getElementById("main")!;
  if (!analysis) {
    empty.hidden = false;
    main.hidden = true;
    return;
  }
  empty.hidden = true;
  main.hidden = false;
  const s = analysis.score;
  const ring = document.getElementById("ring")!;
  ring.textContent = s ? String(s.score) : "—";
  ring.className = `ring ${tone(s?.score)}`;
  document.getElementById("address")!.textContent = analysis.listing.address ?? "This listing";
  document.getElementById("confidence")!.textContent = s
    ? `${s.confidence} confidence · ${analysis.compsCount} comps (${analysis.compsPrimary ?? "n/a"})`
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
    ...((s?.parts.penalties ?? []).map((x) => [x.label, String(x.points)]) as [string, string][]),
    ...((s?.parts.bonuses ?? []).map((x) => [x.label, `+${x.points}`]) as [string, string][]),
  ]);
  const land = analysis.land;
  const flood = land?.flood
    ? `${land.flood.zone}${land.flood.floodway ? " floodway" : land.flood.subtype ? ` · ${land.flood.subtype.toLowerCase()}` : ""}`
    : "—";
  fillDl(document.getElementById("land-dl")!, [
    ["Flood zone", flood],
    ["Soils / septic", land?.soil ? `${land.soil.septic}${land.soil.name ? ` · ${land.soil.name}` : ""}` : "—"],
    ["Slope", land?.slopePct != null ? `${land.slopePct.toFixed(1)}%` : "—"],
    [
      "EPA sites ≤ 0.5 mi",
      land?.epaSites?.length
        ? `${land.epaSites.slice(0, 3).map((e) => `${e.kind} ${e.distanceMi.toFixed(2)} mi`).join("; ")}${land.epaSites.length > 3 ? ` · +${land.epaSites.length - 3} more` : ""}`
        : "None found",
    ],
    [
      "Road frontage",
      land?.roadFrontage == null ? "Unknown" : land.roadFrontage ? "Yes" : "No",
    ],
  ]);
  document.getElementById("land-errors")!.textContent = land?.errors?.length ? land.errors.join(" · ") : "";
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
  scoreMap: Record<string, { badge: string; score: number }>,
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
  const bounds: L.LatLngExpression[] = [];
  for (const l of listings) {
    if (l.lat == null || l.lon == null) continue;
    const sc = scoreMap[l.key]?.score;
    bounds.push([l.lat, l.lon]);
    pts.push([l.lat, l.lon, sc != null ? sc / 100 : 0.2]);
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
  document.getElementById("map-count")!.textContent = `${bounds.length} listings with coordinates`;
  if (heatOn() && pts.length) {
    heatLayer = L.heatLayer(pts, { radius: 28, blur: 18, maxZoom: 16 });
    heatLayer.addTo(map);
  } else {
    pinLayer.addTo(map);
  }
  if (bounds.length) map.fitBounds(bounds as L.LatLngBoundsExpression, { padding: [20, 20], maxZoom: 15 });
  setTimeout(() => map?.invalidateSize(), 80);
}

async function refresh() {
  const stored = await chrome.storage.local.get(["latest", "scores"]);
  render(stored.latest as Analysis | undefined);
  const res = await chrome.runtime.sendMessage({ type: "GET_RESULTS" }).catch(() => undefined);
  const listings: Listing[] = res?.results ?? (stored.latest ? [stored.latest.listing] : []);
  const scoreMap = (res?.scores ?? stored.scores ?? {}) as Record<string, { badge: string; score: number }>;
  renderMap(listings, scoreMap, res?.currentKey ?? stored.latest?.listing?.key);
}

document.getElementById("heat")?.addEventListener("change", () => void refresh());
chrome.storage.onChanged.addListener(() => void refresh());
void refresh();
