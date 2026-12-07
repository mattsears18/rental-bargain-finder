#!/usr/bin/env node
// Print the top listings by expected 5-year IRR, using the same model as the page.
// Usage: node report/scripts/top-irr.mjs [N=10] [csv=report/data/listings.csv]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { underwrite } from "../shared/returns.js";

const here = dirname(fileURLToPath(import.meta.url));
const n = Number(process.argv[2] || 10);
const csv = process.argv[3] || join(here, "../data/listings.csv");
const data = JSON.parse(readFileSync(join(here, "../shared/appreciation.json"), "utf8"));

function parse(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; }
    else if (c !== "\r") f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const h = rows[0];
  return rows.slice(1).filter((r) => r.length > 1).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i]])));
}

const out = [];
for (const r of parse(readFileSync(csv, "utf8"))) {
  const u = underwrite({ price: Number(r.price), rent: Number(r.rent), zip: r.zip, hoaMonthly: Number(r.hoa) || 0 }, undefined, data);
  if (!u || u.scenarios.expected.irr == null) continue;
  const e = u.scenarios.expected;
  out.push({ ...r, irr: e.irr, cirr: u.scenarios.conservative.irr, oirr: u.scenarios.optimistic.irr, profit: e.profit, mult: e.equityMultiple, appr: u.appreciation.expected });
}
out.sort((a, b) => b.irr - a.irr);
const pc = (x) => (x == null ? "n/a" : (x * 100).toFixed(1) + "%");
console.log(`${out.length} listings with a rent estimate. Top ${n} by expected 5-yr IRR:`);
out.slice(0, n).forEach((r, i) => {
  console.log(`${i + 1}. ${r.address}, ${r.city} ${r.zip} (${r.county}) | $${Number(r.price).toLocaleString("en-US")} | rent $${Number(r.rent).toLocaleString("en-US")} (${r.rent_source}) | rent/price ${Number(r.ratioPct).toFixed(2)}% | IRR ${pc(r.irr)} (cons ${pc(r.cirr)}, opt ${pc(r.oirr)}) | profit $${Math.round(r.profit).toLocaleString("en-US")} | ${r.mult.toFixed(2)}x | HOA $${Number(r.hoa || 0).toLocaleString("en-US")}/mo | appr ${pc(r.appr)}/yr | ${r.zillow_url || r.redfin_url}`);
});
