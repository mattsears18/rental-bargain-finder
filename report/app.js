import { underwrite, DEFAULT_DEAL_ASSUMPTIONS } from "./shared/returns.js";

(() => {
  const csvUrl = "data/listings.csv";
  const metaUrl = "data/meta.json";
  const apprUrl = "shared/appreciation.json";
  const STORE_KEY = "rbf.assumptions.v1";
  const COLS = 20;

  const state = {
    rows: [],
    appr: null,
    assume: { ...DEFAULT_DEAL_ASSUMPTIONS },
    sortKey: "irr",
    sortDir: "desc",
  };

  const $ = (id) => document.getElementById(id);

  function parseCsv(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const rows = [];
    let row = [], field = "", i = 0, quoted = false;
    while (i < text.length) {
      const c = text[i];
      if (quoted) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          quoted = false; i++; continue;
        }
        field += c; i++; continue;
      }
      if (c === '"') { quoted = true; i++; continue; }
      if (c === ",") { row.push(field); field = ""; i++; continue; }
      if (c === "\r") { i++; continue; }
      if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; i++; continue; }
      field += c; i++;
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    if (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
    if (!rows.length) return [];
    const header = rows[0].map((h) => h.trim());
    return rows.slice(1).filter((r) => r.some((c) => c !== "")).map((r) => {
      const o = {};
      header.forEach((h, idx) => { o[h] = r[idx] ?? ""; });
      return o;
    });
  }

  function first(row, names) {
    const lower = {};
    for (const k of Object.keys(row)) lower[k.toLowerCase()] = row[k];
    for (const n of names) {
      const v = row[n] ?? lower[n.toLowerCase()];
      if (v != null && String(v).trim() !== "") return String(v).trim();
    }
    return "";
  }

  function num(v) {
    if (v == null || v === "") return null;
    const n = Number(String(v).replace(/[$,%\s]/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  function listingUrl(row) {
    const z = first(row, ["zillow_url", "zillowUrl", "zillow"]);
    if (z && /zillow\.com/i.test(z)) return z;
    const raw = first(row, ["url"]);
    if (raw && /zillow\.com/i.test(raw)) return raw;
    const r = first(row, ["redfin_url", "redfinUrl"]);
    if (r && /redfin\.com/i.test(r)) return r;
    if (raw) return raw;
    return z || r || "";
  }

  function onePctTag(ratio) {
    if (ratio == null) return "none";
    if (ratio >= 1) return "pass";
    if (ratio >= 0.8) return "close";
    return "fail";
  }

  function norm(raw) {
    const price = num(first(raw, ["price"]));
    const rent = num(first(raw, ["rent"]));
    let ratio = num(first(raw, ["ratioPct", "ratio", "rent_to_price", "rentToPrice"]));
    if (ratio == null && rent && price) ratio = (rent / price) * 100;
    const yieldPct = num(first(raw, ["yieldPct", "yield", "gross_yield"]));
    return {
      address: first(raw, ["address", "street", "streetAddress"]),
      city: first(raw, ["city"]),
      county: first(raw, ["county"]),
      zip: first(raw, ["zip", "zipcode"]),
      type: first(raw, ["type", "homeType", "propertyType"]) || "Unknown",
      beds: num(first(raw, ["beds", "bedrooms"])),
      baths: num(first(raw, ["baths", "bathrooms"])),
      sqft: num(first(raw, ["sqft", "livingArea", "sq_ft"])),
      price,
      rent,
      source: first(raw, ["rent_source", "rentSrc", "rentSource", "source"]),
      ratio,
      yieldPct,
      dom: num(first(raw, ["dom", "daysOnMarket", "days_on_market"])),
      mls: first(raw, ["mls", "mlsId", "mls_id"]),
      url: listingUrl(raw),
      tag: onePctTag(ratio),
      hoa: num(first(raw, ["hoa", "hoaMonthly", "hoa_monthly"])),
    };
  }

  function money(n) {
    if (n == null) return "—";
    return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  }
  function rentMoney(n) {
    if (n == null) return "—";
    return n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
  }
  function pct(n, digits = 2) {
    if (n == null) return "—";
    return n.toFixed(digits) + "%";
  }
  function dash(n) { return n == null ? "—" : String(n); }

  function tagLabel(t) {
    return { pass: "Pass", close: "Close", fail: "Fail", none: "No estimate" }[t] || t;
  }

  function fillSelect(el, values) {
    const current = el.value;
    const keep = el.querySelector("option[value='']");
    el.innerHTML = "";
    el.appendChild(keep);
    for (const v of values) {
      const o = document.createElement("option");
      o.value = v; o.textContent = v; el.appendChild(o);
    }
    if ([...el.options].some((o) => o.value === current)) el.value = current;
  }

  function uniqueSorted(rows, key) {
    return [...new Set(rows.map((r) => r[key]).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));
  }

  // ---- 5-year hold model (same shared module as the Chrome extension) ----
  const ASSUME_FIELDS = [
    // [input id, assumption key]; inputs are shown in percent except years
    ["a-down", "downPaymentPct"], ["a-rate", "interestRate"], ["a-rentg", "rentGrowth"],
    ["a-expg", "expenseGrowth"], ["a-sell", "sellingCostPct"], ["a-hold", "holdYears"],
  ];

  function loadAssumptions() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "{}");
      for (const [, k] of ASSUME_FIELDS) if (typeof saved[k] === "number") state.assume[k] = saved[k];
      if (typeof saved.appreciationOverride === "number") state.assume.appreciationOverride = saved.appreciationOverride;
    } catch (_) {}
  }
  function saveAssumptions() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state.assume)); } catch (_) {}
  }
  function writeAssumptionInputs() {
    for (const [id, k] of ASSUME_FIELDS) {
      const v = state.assume[k];
      $(id).value = k === "holdYears" ? v : +(v * 100).toFixed(2);
    }
    const o = state.assume.appreciationOverride;
    $("a-appr").value = o == null ? "" : +(o * 100).toFixed(2);
  }
  function readAssumptionInputs() {
    const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
    const limits = { downPaymentPct: [0, 1], interestRate: [0, 0.25], rentGrowth: [-0.05, 0.15], expenseGrowth: [-0.05, 0.15], sellingCostPct: [0, 0.25] };
    for (const [id, k] of ASSUME_FIELDS) {
      const raw = num($(id).value);
      if (raw == null) continue;
      if (k === "holdYears") state.assume[k] = clamp(Math.round(raw), 1, 30);
      else state.assume[k] = clamp(raw / 100, limits[k][0], limits[k][1]);
    }
    const o = num($("a-appr").value);
    state.assume.appreciationOverride = o == null ? null : clamp(o / 100, -0.05, 0.15);
  }

  function computeReturns(rows) {
    for (const r of rows) {
      const u = underwrite({ price: r.price, rent: r.rent, zip: r.zip, hoaMonthly: r.hoa }, state.assume, state.appr);
      if (!u) { r.irr = r.cirr = r.oirr = r.profit = r.mult = r.appr = null; r.apprInfo = null; continue; }
      const e = u.scenarios.expected;
      r.irr = e.irr == null ? null : e.irr * 100;
      r.cirr = u.scenarios.conservative.irr == null ? null : u.scenarios.conservative.irr * 100;
      r.oirr = u.scenarios.optimistic.irr == null ? null : u.scenarios.optimistic.irr * 100;
      r.profit = e.profit;
      r.mult = e.equityMultiple;
      r.appr = u.appreciation.expected * 100;
      r.apprInfo = u.appreciation;
    }
  }

  function apprTitle(a) {
    if (!a) return "";
    if (a.source === "override") return "Your appreciation setting";
    const pc = (x) => (x == null ? "n/a" : (x * 100).toFixed(1) + "%/yr");
    return a.source === "zip"
      ? `ZIP ${a.zip}: 10-yr ${pc(a.c10)}, 5-yr ${pc(a.c5)}, Zillow 1-yr forecast ${a.f1 == null ? "n/a" : (a.f1 * 100).toFixed(1) + "%"}`
      : "No ZIP data; long-run default";
  }
  const irrText = (n) => (n == null ? "—" : n.toFixed(1) + "%");
  const multText = (n) => (n == null ? "—" : n.toFixed(2) + "×");
  const signedMoney = (n) => (n == null ? "—" : (n < 0 ? "−" : "+") + money(Math.abs(n)));

  function filters() {
    return {
      county: $("f-county").value,
      city: $("f-city").value,
      type: $("f-type").value,
      beds: num($("f-beds").value),
      minPrice: num($("f-min-price").value),
      maxPrice: num($("f-max-price").value),
      tag: $("f-tag").value,
      q: ($("f-q").value || "").trim().toLowerCase(),
    };
  }

  function applyFilters(rows) {
    const f = filters();
    return rows.filter((r) => {
      if (f.county && r.county !== f.county) return false;
      if (f.city && r.city !== f.city) return false;
      if (f.type && r.type !== f.type) return false;
      if (f.beds != null && (r.beds == null || r.beds < f.beds)) return false;
      if (f.minPrice != null && (r.price == null || r.price < f.minPrice)) return false;
      if (f.maxPrice != null && (r.price == null || r.price > f.maxPrice)) return false;
      if (f.tag && r.tag !== f.tag) return false;
      if (f.q) {
        const hay = `${r.address} ${r.city} ${r.zip} ${r.mls}`.toLowerCase();
        if (!hay.includes(f.q)) return false;
      }
      return true;
    });
  }

  const SORT_FNS = {
    irr: (r) => r.irr,
    cirr: (r) => r.cirr,
    profit: (r) => r.profit,
    mult: (r) => r.mult,
    appr: (r) => r.appr,
    hoa: (r) => r.hoa,
    ratio: (r) => r.ratio,
    tag: (r) => ({ pass: 3, close: 2, fail: 1, none: 0 }[r.tag]),
    address: (r) => (r.address || "").toLowerCase(),
    city: (r) => (r.city || "").toLowerCase(),
    county: (r) => (r.county || "").toLowerCase(),
    type: (r) => (r.type || "").toLowerCase(),
    beds: (r) => r.beds,
    baths: (r) => r.baths,
    sqft: (r) => r.sqft,
    price: (r) => r.price,
    rent: (r) => r.rent,
    source: (r) => (r.source || "").toLowerCase(),
    yield: (r) => r.yieldPct,
    dom: (r) => r.dom,
  };

  function sortRows(rows) {
    const fn = SORT_FNS[state.sortKey] || SORT_FNS.irr;
    const dir = state.sortDir === "asc" ? 1 : -1;
    return rows.slice().sort((a, b) => {
      const av = fn(a), bv = fn(b);
      const aEmpty = av == null || av === "";
      const bEmpty = bv == null || bv === "";
      if (aEmpty && bEmpty) return 0;
      if (aEmpty) return 1;
      if (bEmpty) return -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }

  function medianOf(list) {
    if (!list.length) return null;
    const s = list.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function renderSummary(all, shown) {
    const pass = all.filter((r) => r.tag === "pass").length;
    const close = all.filter((r) => r.tag === "close").length;
    const withRent = all.filter((r) => r.ratio != null);
    const median = (() => {
      if (!withRent.length) return null;
      const s = withRent.map((r) => r.ratio).sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    })();
    const fayette = all.filter((r) => r.county === "Fayette").length;
    const madison = all.filter((r) => r.county === "Madison").length;
    const zillowSrc = all.filter((r) => /zillow/i.test(r.source)).length;
    const medianIrr = medianOf(all.map((r) => r.irr).filter((x) => x != null));
    const items = [
      ["Listings", all.length.toLocaleString("en-US")],
      ["Showing", shown.length.toLocaleString("en-US")],
      ["Meet 1% rule", pass.toLocaleString("en-US")],
      ["Close (0.80–0.99%)", close.toLocaleString("en-US")],
      ["Median ratio", median == null ? "—" : pct(median)],
      [`Median ${state.assume.holdYears}-yr IRR`, irrText(medianIrr)],
      ["Have HOA", all.filter((r) => r.hoa != null && r.hoa > 0).length.toLocaleString("en-US")],
      ["IRR ≥ 10%", all.filter((r) => r.irr != null && r.irr >= 10).length.toLocaleString("en-US")],
      ["Fayette", fayette.toLocaleString("en-US")],
      ["Madison", madison.toLocaleString("en-US")],
      ["Zillow rent est.", zillowSrc.toLocaleString("en-US")],
    ];
    $("summary").innerHTML = items.map(([l, n]) =>
      `<div class="stat"><span class="n">${n}</span><span class="l">${l}</span></div>`
    ).join("");
  }

  function renderTable(rows) {
    const tb = $("tbody");
    if (!rows.length) {
      tb.innerHTML = `<tr><td colspan="${COLS}">No listings match these filters.</td></tr>`;
      return;
    }
    const html = rows.map((r) => {
      const href = r.url ? escapeAttr(r.url) : "";
      const addr = escapeHtml(r.address || "—");
      const link = href ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${addr}</a>` : addr;
      return `<tr>
        <td class="ratio irr" title="${escapeAttr(`Conservative ${irrText(r.cirr)} · optimistic ${irrText(r.oirr)}`)}">${irrText(r.irr)}</td>
        <td class="num">${irrText(r.cirr)}</td>
        <td class="num">${signedMoney(r.profit)}</td>
        <td class="num">${multText(r.mult)}</td>
        <td class="num" title="${escapeAttr(apprTitle(r.apprInfo))}">${r.appr == null ? "—" : r.appr.toFixed(1) + "%"}</td>
        <td class="num">${r.hoa == null || r.hoa === 0 ? "—" : money(r.hoa)}</td>
        <td class="num ratio">${pct(r.ratio, 3)}</td>
        <td><span class="tag ${r.tag}">${tagLabel(r.tag)}</span></td>
        <td class="address">${link}</td>
        <td>${escapeHtml(r.city)}</td>
        <td>${escapeHtml(r.county)}</td>
        <td>${escapeHtml(r.type)}</td>
        <td class="num">${dash(r.beds)}</td>
        <td class="num">${r.baths == null ? "—" : r.baths}</td>
        <td class="num">${r.sqft == null ? "—" : r.sqft.toLocaleString("en-US")}</td>
        <td class="num">${money(r.price)}</td>
        <td class="num">${rentMoney(r.rent)}</td>
        <td class="source">${escapeHtml(r.source || "—")}</td>
        <td class="num">${pct(r.yieldPct, 2)}</td>
        <td class="num">${dash(r.dom)}</td>
      </tr>`;
    }).join("");
    tb.innerHTML = html;
  }

  function escapeHtml(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  }
  function escapeAttr(s) { return escapeHtml(s); }

  function updateSortHeaders() {
    document.querySelectorAll("thead th[data-key]").forEach((th) => {
      if (th.dataset.key === state.sortKey) th.setAttribute("aria-sort", state.sortDir === "asc" ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
    });
  }

  function redraw() {
    const shown = sortRows(applyFilters(state.rows));
    renderSummary(state.rows, shown);
    renderTable(shown);
    $("result-count").textContent = `Showing ${shown.length.toLocaleString("en-US")} of ${state.rows.length.toLocaleString("en-US")} listings.`;
    updateSortHeaders();
  }

  function formatLongDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return iso || "";
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }) + " (Eastern)";
  }

  async function main() {
    let meta = {};
    try { meta = await (await fetch(metaUrl)).json(); } catch (_) {}
    const text = await (await fetch(csvUrl)).text();
    state.rows = parseCsv(text).map(norm);
    try { state.appr = await (await fetch(apprUrl)).json(); } catch (_) { state.appr = null; }
    loadAssumptions();
    writeAssumptionInputs();
    computeReturns(state.rows);
    const onAssume = () => { readAssumptionInputs(); saveAssumptions(); computeReturns(state.rows); redraw(); };
    $("assume").addEventListener("change", onAssume);
    $("assume").addEventListener("input", (e) => { if (e.target.tagName === "INPUT") onAssume(); });
    $("a-reset").addEventListener("click", () => {
      state.assume = { ...DEFAULT_DEAL_ASSUMPTIONS };
      writeAssumptionInputs(); saveAssumptions(); computeReturns(state.rows); redraw();
    });
    fillSelect($("f-county"), uniqueSorted(state.rows, "county"));
    fillSelect($("f-city"), uniqueSorted(state.rows, "city"));
    fillSelect($("f-type"), uniqueSorted(state.rows, "type"));
    const date = meta.date ? formatLongDate(meta.date) : "";
    $("as-of").textContent = date
      ? `Data as of ${date}. ${state.rows.length.toLocaleString("en-US")} listings.`
      : `${state.rows.length.toLocaleString("en-US")} listings.`;
    $("filters").addEventListener("input", redraw);
    $("filters").addEventListener("change", redraw);
    $("f-reset").addEventListener("click", () => { setTimeout(redraw, 0); });
    document.querySelectorAll("thead th[data-key] button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.parentElement.dataset.key;
        if (state.sortKey === key) state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
        else { state.sortKey = key; state.sortDir = key === "address" || key === "city" || key === "county" || key === "type" || key === "source" ? "asc" : "desc"; }
        redraw();
      });
    });
    redraw();
  }

  main().catch((err) => {
    $("as-of").textContent = "Could not load the listings data.";
    $("tbody").innerHTML = `<tr><td colspan="${COLS}">${escapeHtml(err.message || String(err))}</td></tr>`;
  });
})();
