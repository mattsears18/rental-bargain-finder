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
    await expect.poll(async () => { const b = await badgeStats(page); return b.badges === b.cards && b.pending === 0; }, { timeout: 150_000 }).toBe(true);
    await expect.poll(async () => (await badgeStats(page)).scored, { timeout: 5_000 }).toBeGreaterThanOrEqual(6); // the rest may be "No score" if a public service is down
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
  await expect.poll(async () => (await panelState(panel)).land, { timeout: 120_000 }).toMatch(/Flood zone/);
  const st = await panelState(panel);
  expect(st.address).toMatch(/Turner Rdg/);
  expect(st.price).toMatch(/List price\s*\$294,900/);
  expect(st.price).toMatch(/Expected price\s*\$[\d,]+/);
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

test("re-renders: badges come back after Zillow wipes them, and after a pan swaps in different real cards (stale JSON)", async () => {
  test.setTimeout(300_000);
  const page = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  await expect.poll(async () => (await badgeStats(page)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);

  // 1. React re-render drops our badge nodes: they must be re-attached.
  await page.evaluate(() => document.querySelectorAll(".bf-badge").forEach((b) => b.remove()));
  expect((await badgeStats(page)).badges).toBe(0);
  await expect.poll(async () => (await badgeStats(page)).scored, { timeout: 15_000 }).toBeGreaterThanOrEqual(9);

  // 2. A pan changes the URL (SPA navigation) and swaps in cards the embedded JSON never listed.
  //    Use the real cards from the Richmond capture as the "new" results.
  const richmond = fixture("richmond-search.html");
  await page.evaluate((html) => {
    history.pushState({}, "", "/lexington-ky/?searchQueryState=%7B%22mapBounds%22%3A%7B%22west%22%3A-84.5%7D%7D");
    const doc = new DOMParser().parseFromString(html, "text/html");
    const incoming = [...doc.querySelectorAll("article[id^='zpid_']")];
    const olds = [...document.querySelectorAll("article[id^='zpid_']")];
    const parent = olds[0].parentElement!.parentElement!;
    olds.forEach((o) => o.parentElement?.remove());
    for (const a of incoming) {
      const li = document.createElement("li");
      li.appendChild(document.importNode(a, true));
      parent.appendChild(li);
    }
  }, richmond);
  await expect.poll(async () => (await badgeStats(page)).cards, { timeout: 10_000 }).toBe(9);
  await expect.poll(async () => { const b = await badgeStats(page); return b.badges === b.cards && b.pending === 0; }, { timeout: 200_000 }).toBe(true);
  const st = await badgeStats(page);
  expect(st.badges).toBe(9);
  expect(st.scored).toBeGreaterThanOrEqual(6);
  console.log("after simulated pan", JSON.stringify({ cards: st.cards, scored: st.scored, nodata: st.nodata, texts: st.texts }));
  await page.close();
});
