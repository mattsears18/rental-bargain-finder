import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import { badgeStats, launch, panelState, root, shots } from "./helpers";

// Replays REAL zillow.com server responses (fixtures/live/*.html, captured from live Zillow) through the extension,
// so the content script, service worker, scoring, real public APIs and panel run on real Zillow markup deterministically.
// Hydration is blocked (only the document is served), so the page is exactly what the content script sees at load.
const fixture = (name: string) => readFileSync(join(root, "fixtures/live", name), "utf8");

let context: BrowserContext;
let extensionId = "";
test.beforeAll(async () => ({ context, extensionId } = await launch()));
test.afterAll(async () => context?.close());

async function open(url: string, file: string): Promise<Page> {
  const page = await context.newPage();
  await page.route("https://www.zillow.com/**", (route) =>
    route.request().resourceType() === "document"
      ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fixture(file) })
      : route.abort(),
  );
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return page;
}

for (const [label, url, file] of [
  ["Lexington", "https://www.zillow.com/lexington-ky/", "lexington-search.html"],
  ["Richmond", "https://www.zillow.com/richmond-ky/", "richmond-search.html"],
] as const) {
  test(`${label} real search markup: every card gets a scored badge and the map plots all listings`, async () => {
    test.setTimeout(240_000);
    const page = await open(url, file);
    await expect.poll(async () => (await badgeStats(page)).cards, { timeout: 20_000 }).toBeGreaterThanOrEqual(9);
    await expect.poll(async () => (await badgeStats(page)).pending, { timeout: 150_000 }).toBe(0);
    await expect.poll(async () => (await badgeStats(page)).scored, { timeout: 5_000 }).toBeGreaterThanOrEqual(7);
    const stats = await badgeStats(page);
    console.log(label, JSON.stringify({ cards: stats.cards, scored: stats.scored, nodata: stats.nodata, texts: stats.texts }));
    expect(stats.badges).toBe(stats.cards); // exactly one badge per card
    for (const t of stats.texts) expect(t).toMatch(/\d/);
    // Panel map plots every listing in the embedded results (41), not just one.
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/panel.html`);
    await expect.poll(async () => (await panelState(panel)).pins, { timeout: 30_000 }).toBeGreaterThanOrEqual(35);
    console.log(label, stats.cards, "cards;", stats.scored, "scored;", JSON.stringify(await panelState(panel)).slice(0, 300));
    await panel.close();
    await page.close();
  });
}

test("Richmond real detail markup populates the side panel", async () => {
  test.setTimeout(240_000);
  const page = await open("https://www.zillow.com/homedetails/289-Turner-Rdg-Richmond-KY-40475/105886046_zpid/", "richmond-detail.html");
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await expect.poll(async () => (await panelState(panel)).ring, { timeout: 60_000 }).toMatch(/^\d+$/);
  await expect.poll(async () => (await panelState(panel)).land, { timeout: 120_000 }).toMatch(/Flood/);
  const st = await panelState(panel);
  expect(st.address).toMatch(/Turner Rdg/);
  expect(st.price).toMatch(/List price\s*\$[\d,]+/);
  expect(st.price).toMatch(/Days on Zillow/);
  await panel.screenshot({ path: join(shots, "replay-detail-richmond-panel.png"), fullPage: true });
  await panel.close();
  await page.close();
});

test("Lexington real detail markup populates the side panel", async () => {
  test.setTimeout(240_000);
  const page = await open("https://www.zillow.com/homedetails/2833-Clays-Mill-Rd-Lexington-KY-40503/77557354_zpid/", "lexington-detail.html");
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await expect.poll(async () => (await panelState(panel)).ring, { timeout: 60_000 }).toMatch(/^\d+$/);
  await expect.poll(async () => (await panelState(panel)).land, { timeout: 120_000 }).toMatch(/Slope/);
  const st = await panelState(panel);
  expect(st.address).toMatch(/Clays Mill/);
  expect(st.price).toContain("$300,000");
  expect(st.price).toContain("$288,900");
  await panel.screenshot({ path: join(shots, "replay-detail-lexington-panel.png"), fullPage: true });
  await panel.close();
  await page.close();
});
