import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { badgeStats, launch, root, shots } from "./helpers";

// Real Zillow search captures replayed through the extension, then the Top scored tab's Export / Import buttons used for
// real (an actual browser download and a real file chooser). Land checks use the public APIs, so the exported rows carry
// real flood / soil / parcel / EPA data.
const fixture = (name: string) => readFileSync(join(root, "fixtures/live", name), "utf8");
let context: BrowserContext;
let extensionId = "";
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => ({ context, extensionId } = await launch()));
test.afterAll(async () => context?.close());

async function open(url: string, file: string): Promise<Page> {
  const html = fixture(file);
  const page = await context.newPage();
  await page.route("https://www.zillow.com/**", (route) =>
    route.request().resourceType() === "document"
      ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html })
      : route.abort(),
  );
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return page;
}

const summary = (p: Page) => p.textContent("#top-summary").then((s) => s ?? "");
const savedCount = (p: Page) => p.evaluate(async () => Object.keys((await chrome.storage.local.get("saved")).saved ?? {}).length);

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && src[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

let exported: { json: any; csv: string[][]; jsonPath: string };

test("Export CSV and JSON download every saved listing with its checks and price history", async () => {
  test.setTimeout(480_000);
  const lex = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  const rich = await open("https://www.zillow.com/richmond-ky/", "richmond-search.html");
  await expect.poll(async () => (await badgeStats(lex)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  // wait until the land checks have produced a good number of records with flood, soil and parcel data
  await expect
    .poll(
      () => panel.evaluate(async () => Object.values((await chrome.storage.local.get("saved")).saved ?? {}).filter((r: any) => r.parcelId && r.floodZone !== undefined && r.soil).length),
      { timeout: 420_000 },
    )
    .toBeGreaterThanOrEqual(10);
  await panel.click("#tab-top");
  await expect.poll(async () => (await panel.locator("#top-rows .trow").count()), { timeout: 30_000 }).toBeGreaterThanOrEqual(40);
  const total = await savedCount(panel);

  // Filters must not limit the export: narrow the view to a handful, then export.
  await panel.selectOption("#f-county", "madison");
  const [csvDl] = await Promise.all([panel.waitForEvent("download"), panel.click("#export-csv")]);
  const [jsonDl] = await Promise.all([panel.waitForEvent("download"), panel.click("#export-json")]);
  expect(csvDl.suggestedFilename()).toMatch(/^bargain-finder-\d{4}-\d{2}-\d{2}\.csv$/);
  expect(jsonDl.suggestedFilename()).toMatch(/^bargain-finder-\d{4}-\d{2}-\d{2}\.json$/);
  mkdirSync(join(root, "tmp/export"), { recursive: true });
  const csvPath = join(root, "tmp/export/saved.csv");
  const jsonPath = join(root, "tmp/export/saved.json");
  await csvDl.saveAs(csvPath);
  await jsonDl.saveAs(jsonPath);
  const json = JSON.parse(readFileSync(jsonPath, "utf8"));
  const csv = parseCsv(readFileSync(csvPath, "utf8"));
  await panel.selectOption("#f-county", "all");

  expect(json.format).toBe("bargain-finder-export");
  expect(json.count).toBeGreaterThanOrEqual(total - 5); // pages may still add a few while the files are written
  expect(json.listings).toHaveLength(json.count);
  expect(csv.length - 1).toBe(json.count);
  const head = csv[0];
  for (const c of ["zpid","address","county","type","list_price","expected_price","gap_pct","score","confidence","reason","flood_zone","slope_pct","soil","epa_sites_nearby","road_frontage","parcel_id","city","zip","beds","baths","home_type","lat","lon","zillow_url","first_seen","last_seen","price_history"]) expect(head).toContain(c);
  expect(csv.every((r) => r.length === head.length), "every CSV row has the same number of cells").toBe(true);
  const col = (name: string) => head.indexOf(name);
  const counties = new Set(csv.slice(1).map((r) => r[col("county")]));
  expect([...counties].sort()).toEqual(["fayette", "madison"]);
  const withLand = json.listings.filter((l: any) => l.parcelId && l.floodZone !== undefined);
  console.log("export:", json.count, "listings;", withLand.length, "with parcel+flood;", json.listings.filter((l: any) => l.slopePct != null).length, "with slope;", json.listings.filter((l: any) => l.soil).length, "with soils");
  expect(withLand.length).toBeGreaterThanOrEqual(5);
  expect(json.listings.filter((l: any) => l.soil).length).toBeGreaterThanOrEqual(5);
  expect(json.listings.filter((l: any) => l.beds != null && l.baths != null && l.city && l.zip && l.homeType).length).toBeGreaterThanOrEqual(30);
  const best = csv[1];
  expect(Number(best[col("score")])).toBeGreaterThan(0);
  expect(best[col("zillow_url")]).toMatch(/^https:\/\/www\.zillow\.com\//);
  expect(best[col("price_history")]).toMatch(/^\d{4}-\d{2}-\d{2}:\d+/);
  const scores = csv.slice(1).map((r) => Number(r[col("score")]));
  expect(scores).toEqual([...scores].sort((a, b) => b - a));
  expect(await panel.textContent("#data-note")).toMatch(/Exported \d+ listings as JSON/);
  exported = { json, csv, jsonPath };
  await panel.screenshot({ path: join(shots, "export-import-tools.png") });
  await panel.close();
  await lex.close();
  await rich.close();
});

test("Import JSON restores a cleared dataset, merges idempotently, and refuses bad files", async () => {
  test.setTimeout(180_000);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await panel.click("#tab-top");
  const n = exported.json.count as number;

  await panel.click("#clear-saved");
  await panel.click("#clear-saved");
  await expect.poll(() => savedCount(panel), { timeout: 10_000 }).toBe(0);

  // restore from the exported file through the real file chooser
  const [chooser] = await Promise.all([panel.waitForEvent("filechooser"), panel.click("#import-json")]);
  await chooser.setFiles(exported.jsonPath);
  await expect.poll(() => panel.textContent("#data-note"), { timeout: 20_000 }).toMatch(new RegExp(`Imported ${n}: ${n} new, 0 updated, 0 unchanged`));
  expect(await savedCount(panel)).toBeGreaterThanOrEqual(n); // scoring that was still running when the data was cleared may add a few
  await expect.poll(async () => (await summary(panel)), { timeout: 20_000 }).toMatch(/saved/);
  const restored = await panel.evaluate(async () => Object.values((await chrome.storage.local.get("saved")).saved));
  const orig = new Map(exported.json.listings.map((l: any) => [l.key, l]));
  const stable = (r: any) => ({ key: r.key, address: r.address, county: r.county, type: r.type, price: r.price, floodZone: r.floodZone, soil: r.soil, parcelId: r.parcelId, beds: r.beds, baths: r.baths, city: r.city, zip: r.zip, firstSeen: r.firstSeen });
  let same = 0;
  for (const r of restored as any[]) if (orig.has(r.key)) { expect(stable(r)).toEqual(stable(orig.get(r.key))); same++; }
  expect(same).toBe(n);

  // same file again: nothing changes
  const [c2] = await Promise.all([panel.waitForEvent("filechooser"), panel.click("#import-json")]);
  await c2.setFiles(exported.jsonPath);
  await expect.poll(() => panel.textContent("#data-note"), { timeout: 20_000 }).toMatch(new RegExp(`Imported ${n}: 0 new, 0 updated, ${n} unchanged`));
  expect(await savedCount(panel)).toBeGreaterThanOrEqual(n);

  // a CSV or garbage file is refused with a plain message and changes nothing
  const [c3] = await Promise.all([panel.waitForEvent("filechooser"), panel.click("#import-json")]);
  await c3.setFiles({ name: "saved.json", mimeType: "application/json", buffer: Buffer.from("zpid,score\n1,2\n") });
  await expect.poll(() => panel.textContent("#data-note"), { timeout: 10_000 }).toMatch(/not valid JSON/);
  expect(await savedCount(panel)).toBeGreaterThanOrEqual(n);
  const [c4] = await Promise.all([panel.waitForEvent("filechooser"), panel.click("#import-json")]);
  await c4.setFiles({ name: "x.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ listings: [{ key: "k", url: "javascript:alert(1)" }] })) });
  await expect.poll(() => panel.textContent("#data-note"), { timeout: 10_000 }).toMatch(/No usable listings/);
  expect(await savedCount(panel)).toBeGreaterThanOrEqual(n);
  await panel.screenshot({ path: join(shots, "import-result.png") });
  await panel.close();
});

test("thousands of listings: a 6,000-listing file imports, ranks, exports and survives a worker restart", async () => {
  test.setTimeout(240_000);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await panel.click("#tab-top");
  const base = exported.json.listings[0];
  const now = Date.now();
  const big = Array.from({ length: 6000 }, (_, i) => ({
    ...base,
    key: `zpid:9${String(i).padStart(7, "0")}`,
    zpid: `9${String(i).padStart(7, "0")}`,
    address: `${i} Test Rd, Richmond, KY`,
    score: i % 100,
    price: 150_000 + i * 10,
    lastSeen: now,
    firstSeen: now - 3 * 86_400_000,
    priceHistory: [{ t: now - 3 * 86_400_000, price: 160_000 + i * 10 }, { t: now, price: 150_000 + i * 10 }],
  }));
  const t0 = Date.now();
  const [chooser] = await Promise.all([panel.waitForEvent("filechooser"), panel.click("#import-json")]);
  await chooser.setFiles({ name: "big.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ listings: big })) });
  await expect.poll(() => panel.textContent("#data-note"), { timeout: 60_000 }).toMatch(/Imported 6000: 6000 new/);
  const secs = (Date.now() - t0) / 1000;
  const count = await savedCount(panel);
  console.log(`6000-listing import took ${secs.toFixed(1)}s; saved now ${count}`);
  expect(count).toBeGreaterThanOrEqual(exported.json.count + 6000); // pages still open may add a few
  await expect.poll(() => summary(panel), { timeout: 20_000 }).toMatch(new RegExp(`${count} saved`));
  // ranking still renders only a page of rows
  expect(await panel.locator("#top-rows .trow").count()).toBe(100);
  const [dl] = await Promise.all([panel.waitForEvent("download"), panel.click("#export-csv")]);
  const p = join(root, "tmp/export/big.csv");
  await dl.saveAs(p);
  expect(parseCsv(readFileSync(p, "utf8")).length - 1).toBeGreaterThanOrEqual(count);
  const size = await panel.evaluate(async () => chrome.storage.local.getBytesInUse(null));
  console.log("storage bytes in use:", size);

  // restart the worker; the stored dataset is intact
  const cdp = await context.newCDPSession(panel);
  await cdp.send("ServiceWorker.enable");
  const stopped = new Promise<void>((resolve) => cdp.on("ServiceWorker.workerVersionUpdated", (e) => e.versions.some((v) => v.runningStatus === "stopped") && resolve()));
  await cdp.send("ServiceWorker.stopAllWorkers");
  await stopped;
  expect(await savedCount(panel)).toBe(count);
  writeFileSync(join(root, "tmp/export/big-info.txt"), `${count} listings, ${size} bytes in chrome.storage.local, import ${secs}s\n`);
  await panel.click("#clear-saved");
  await panel.click("#clear-saved");
  await expect.poll(() => savedCount(panel), { timeout: 10_000 }).toBe(0);
  await panel.close();
});
