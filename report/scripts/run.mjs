#!/usr/bin/env node
// Rent-to-price ratio for every active for-sale listing in Fayette + Madison KY. Free sources only:
//   listings: Redfin search CSV (gis-csv) over county polygons, split by price band (350-row cap)
//   rent:     Redfin per-property rental estimate; fallback Census ACS B25031 median gross rent by bedrooms (ZCTA)
// Usage: node run.mjs [--refresh-rent]   -> data/*.json, rent-ratio-YYYY-MM-DD.csv
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const COUNTIES = path.resolve(ROOT, "../ranker/data/counties.geojson"); // Census TIGER outlines
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CAP = 350;
const KEYFILE = path.join(process.env.HOME ?? "", ".config/rent-ratio.env"); // CENSUS_API_KEY=... (free key)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date().toLocaleDateString("en-CA"); // box clock is America/New_York
fs.mkdirSync(path.join(ROOT, "data"), { recursive: true });

function parseCsv(text) {
  const rows = [];
  let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

async function get(url, tries = 4) {
  for (let a = 0; a < tries; a++) {
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (r.ok) return r.text();
    if (a === tries - 1) throw new Error(`HTTP ${r.status} ${url.slice(0, 120)}`);
    await sleep(1500 * (a + 1));
  }
}

// The query URL must stay short (HTTP 414), so the search polygon is a simplified, slightly enlarged outline;
// every row is then re-checked against the exact outline by point-in-polygon.
function dp(pts, tol) {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let maxD = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs((b[0] - a[0]) * (a[1] - pts[i][1]) - (a[0] - pts[i][0]) * (b[1] - a[1])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-12);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD <= tol) return [a, b];
  return [...dp(pts.slice(0, idx + 1), tol).slice(0, -1), ...dp(pts.slice(idx), tol)];
}
const inRing = (lon, lat, ring) => { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [xi, yi] = ring[i], [xj, yj] = ring[j]; if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) ins = !ins; } return ins; };
const shapes = JSON.parse(fs.readFileSync(COUNTIES, "utf8")).features.map((f) => {
  const ring = f.geometry.coordinates[0];
  const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length, cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const simp = dp(ring.slice(0, -1), 0.0015).map(([x, y]) => [cx + (x - cx) * 1.012, cy + (y - cy) * 1.012]);
  simp.push(simp[0]);
  return { name: f.properties.NAME.replace(" County", ""), ring, poly: simp.map((p) => `${p[0].toFixed(5)} ${p[1].toFixed(5)}`).join(",") };
});

async function band(poly, lo, hi, uipt, out, log) {
  const q = new URLSearchParams({ al: "1", num_homes: String(CAP), ord: "price-asc", page_number: "1", status: "9", sf: "1,2,3,5,6,7", v: "8", uipt, user_poly: poly });
  if (lo != null) q.set("min_price", lo);
  if (hi != null) q.set("max_price", hi);
  const csv = parseCsv(await get(`https://www.redfin.com/stingray/api/gis-csv?${q}`));
  const head = csv[0];
  const rows = csv.slice(1).filter((r) => r.length === head.length && r[0]);
  log.requests++;
  await sleep(250);
  if (rows.length >= CAP - 1) {
    const prices = rows.map((r) => +r[head.indexOf("PRICE")]).filter(Boolean);
    const top = Math.max(...prices), bot = lo ?? Math.min(...prices);
    if (top > bot) {
      const mid = Math.floor((bot + top) / 2);
      await band(poly, lo, mid, uipt, out, log);
      await band(poly, mid + 1, hi, uipt, out, log);
      return;
    }
    log.warnings.push(`band ${lo}-${hi} uipt ${uipt} at cap with a single price; some listings may be missing`);
  }
  for (const r of rows) out.push(Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

const norm = (r, county) => {
  const url = r["URL (SEE https://www.redfin.com/buy-a-home/comparative-market-analysis FOR INFO ON PRICING)"];
  return {
    id: url.split("/").pop(), county, address: r["ADDRESS"], city: r["CITY"], zip: r["ZIP OR POSTAL CODE"], type: r["PROPERTY TYPE"],
    price: +r["PRICE"] || null, beds: r["BEDS"] === "" ? null : +r["BEDS"], baths: r["BATHS"] === "" ? null : +r["BATHS"],
    sqft: +r["SQUARE FEET"] || null, lot: +r["LOT SIZE"] || null, year: +r["YEAR BUILT"] || null, dom: r["DAYS ON MARKET"] === "" ? null : +r["DAYS ON MARKET"],
    hoa: +r["HOA/MONTH"] || null, status: r["STATUS"], mls: r["MLS#"], url, lat: +r["LATITUDE"], lon: +r["LONGITUDE"],
  };
};

async function fetchListings() {
  const log = { requests: 0, warnings: [] };
  const all = new Map();
  const perCounty = {};
  for (const s of shapes) {
    const rows = [];
    await band(s.poly, null, null, "1,2,3,4,5,6,7,8", rows, log);
    const inside = (r) => inRing(+r["LONGITUDE"], +r["LATITUDE"], s.ring);
    const mine = new Map(rows.filter(inside).map((r) => [norm(r, s.name).id, norm(r, s.name)]));
    // Independent check: re-pull one property type at a time and require the same set.
    const alt = new Set();
    for (const t of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const rr = [];
      await band(s.poly, null, null, String(t), rr, log);
      rr.filter(inside).forEach((r) => alt.add(norm(r, s.name).id));
    }
    const missing = [...alt].filter((id) => !mine.has(id)), extra = [...mine.keys()].filter((id) => !alt.has(id));
    perCounty[s.name] = { byPrice: mine.size, byType: alt.size, onlyByType: missing.length, onlyByPrice: extra.length };
    for (const [id, l] of mine) if (!all.has(id)) all.set(id, l);
    for (const id of missing) log.warnings.push(`${s.name}: ${id} only appeared in the per-type pass`);
  }
  return { listings: [...all.values()], perCounty, log };
}

const isBuilding = (l) => !/vacant land|parking|timeshare/i.test(l.type) && !(/^other$/i.test(l.type) && !l.beds && !l.sqft);

async function redfinRent(ids, cache) {
  let i = 0, done = 0;
  const worker = async () => {
    for (;;) {
      const id = ids[i++];
      if (!id) return;
      try {
        const t = await get(`https://www.redfin.com/stingray/api/home/details/rental-estimate?propertyId=${id}&accessLevel=1`, 3);
        const p = JSON.parse(t.replace(/^\{\}&&/, "")).payload?.rentalEstimateInfo;
        cache[id] = { at: today, rent: p?.predictedValue ?? null, lo: p?.predictedValueLow ?? null, hi: p?.predictedValueHigh ?? null };
      } catch (e) { cache[id] = { at: today, rent: null, err: String(e.message) }; }
      if (++done % 100 === 0) console.error(`  rent ${done}/${ids.length}`);
      await sleep(120);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
}

async function acsByZcta() {
  const f = path.join(ROOT, "data/acs-b25031.json");
  if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 30 * 864e5) return JSON.parse(fs.readFileSync(f, "utf8"));
  const vars = [1, 2, 3, 4, 5, 6, 7].map((n) => `B25031_00${n}E`).join(",");
  const key = process.env.CENSUS_API_KEY ?? (fs.existsSync(KEYFILE) ? /CENSUS_API_KEY=(\S+)/.exec(fs.readFileSync(KEYFILE, "utf8"))?.[1] : "");
  const j = JSON.parse(await get(`https://api.census.gov/data/2023/acs/acs5?get=${vars}&for=zip%20code%20tabulation%20area:*${key ? `&key=${key}` : ""}`));
  const out = {};
  for (const r of j.slice(1)) out[r[7]] = r.slice(0, 7).map((v) => (+v > 0 ? +v : null));
  fs.writeFileSync(f, JSON.stringify(out));
  return out;
}

async function main() {
  const t0 = Date.now();
  const { listings, perCounty, log } = await fetchListings();
  console.error(`listings ${listings.length}, redfin requests ${log.requests}`);
  const kept = listings.filter(isBuilding), dropped = listings.length - kept.length;
  const rentFile = path.join(ROOT, "data/redfin-rent-cache.json");
  const cache = fs.existsSync(rentFile) ? JSON.parse(fs.readFileSync(rentFile, "utf8")) : {};
  const stale = (c) => !c || process.argv.includes("--refresh-rent") || (Date.now() - Date.parse(c.at)) / 864e5 > 7 || (c.err && c.at !== today);
  await redfinRent(kept.filter((l) => stale(cache[l.id])).map((l) => l.id), cache);
  fs.writeFileSync(rentFile, JSON.stringify(cache));
  const acs = await acsByZcta().catch((e) => (log.warnings.push(`ACS unavailable: ${e.message}`), {}));

  const rows = kept.map((l) => {
    const rf = cache[l.id];
    let rent = null, src = "none", note = "";
    const multi = /multi-family/i.test(l.type);
    if (rf?.rent) { rent = rf.rent; src = "Redfin estimate"; }
    else {
      const a = acs[l.zip];
      let per = null;
      if (a) {
        const col = l.beds == null ? 0 : l.beds === 0 ? 1 : Math.min(l.beds, 5) + 1; // B25031_00{col+1}
        per = a[col] ?? a[0];
      }
      if (per) {
        const units = multi ? (/5\+/.test(l.type) ? null : 2) : 1;
        if (units) { rent = per * units; src = multi ? "ACS ZIP x2 units (assumed)" : "ACS ZIP by bedrooms"; }
      }
    }
    const ratio = rent && l.price ? rent / l.price : null;
    return { ...l, rent, rentSrc: src, rentLo: rf?.lo ?? null, rentHi: rf?.hi ?? null, ratioPct: ratio ? +(ratio * 100).toFixed(3) : null, yieldPct: ratio ? +(ratio * 1200).toFixed(2) : null };
  });
  rows.sort((a, b) => (b.ratioPct ?? -1) - (a.ratioPct ?? -1));

  const sum = {
    date: today, perCounty, requestsRedfinListings: log.requests, warnings: log.warnings,
    fetched: listings.length, droppedNoBuilding: dropped, kept: rows.length,
    byCounty: Object.fromEntries(shapes.map((s) => [s.name, rows.filter((r) => r.county === s.name).length])),
    bySrc: rows.reduce((m, r) => ((m[r.rentSrc] = (m[r.rentSrc] ?? 0) + 1), m), {}),
    pass: rows.filter((r) => r.ratioPct >= 1).length, near: rows.filter((r) => r.ratioPct >= 0.8 && r.ratioPct < 1).length,
    secs: Math.round((Date.now() - t0) / 1000),
  };
  fs.writeFileSync(path.join(ROOT, "data/latest.json"), JSON.stringify({ summary: sum, rows }));
  const cols = ["id", "county", "address", "city", "zip", "type", "beds", "baths", "sqft", "price", "rent", "rentSrc", "ratioPct", "yieldPct", "dom", "status", "mls", "year", "lot", "hoa", "url"];
  const cell = (v) => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const csvBody = [cols.join(","), ...rows.map((r) => cols.map((c) => cell(r[c])).join(","))].join("\n") + "\n";
  fs.writeFileSync(path.join(ROOT, "data", `rent-ratio-${today}.csv`), csvBody);
  fs.writeFileSync(path.join(ROOT, "data/listings.csv"), csvBody);
  console.log(JSON.stringify(sum, null, 1));
}
main().catch((e) => (console.error(e), process.exit(1)));
