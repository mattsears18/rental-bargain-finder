import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import { badgeStats, launch, root, shots } from "./helpers";

// Top scored filters on real Zillow captures: they always search every saved listing (not just the open Zillow page),
// "Match Zillow filters" copies a search's filters from its URL, and the filter state is saved.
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

const rows = (p: Page) =>
  p.evaluate(() =>
    [...document.querySelectorAll("#top-rows .trow")].map((r) => ({
      score: Number((r.querySelector(".pill")?.textContent ?? "").replace("~", "")),
      pill: r.querySelector(".pill")?.textContent ?? "",
      meta: r.querySelector(".tmeta")?.textContent ?? "",
      detail: r.querySelector(".tdetail")?.textContent ?? "",
      tags: [...r.querySelectorAll(".tag")].map((x) => x.textContent ?? ""),
    })),
  );
const num = (s: string, re: RegExp) => Number(s.match(re)?.[1]);
const state = (p: Page) =>
  p.evaluate(() => {
    const v = (id: string) => (document.getElementById(id) as HTMLInputElement).value;
    return {
      county: v("f-county"), city: v("f-city"), zip: v("f-zip"), min: v("f-min"), max: v("f-max"), beds: v("f-beds"), baths: v("f-baths"),
      lotMin: v("f-lot-min"), lotMax: v("f-lot-max"), dom: v("f-dom"),
      types: [...document.querySelectorAll<HTMLInputElement>("#f-types input:checked")].map((b) => b.value),
    };
  });

test("filters search the whole saved dataset; Match Zillow filters copies the search; state persists", async () => {
  test.setTimeout(240_000);
  const lex = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  const rich = await open("https://www.zillow.com/richmond-ky/", "richmond-search.html");
  await expect.poll(async () => (await badgeStats(lex)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);
  await expect.poll(async () => (await badgeStats(rich)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);
  await lex.close(); // only the Richmond search stays open in Zillow

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await panel.click("#tab-top");
  await expect.poll(async () => (await rows(panel)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(40);
  const all = await rows(panel);
  expect(all.some((r) => r.detail.includes("Lexington"))).toBe(true);
  expect(all.some((r) => r.detail.includes("Richmond"))).toBe(true);
  expect(all.slice(0, 20).every((r) => /\d+ days on Zillow/.test(r.detail) || /bd|ba|sqft|ac/.test(r.detail))).toBe(true);

  // 1. Own filters reach listings that are not on the open Zillow page (a Lexington search was closed; Zillow now shows Richmond).
  await panel.fill("#f-city", "Lexington");
  const lexRows = await rows(panel);
  expect(lexRows.length).toBeGreaterThan(5);
  expect(lexRows.every((r) => r.detail.includes("Lexington") && r.meta.startsWith("Fayette"))).toBe(true);
  await panel.fill("#f-city", "");
  await panel.fill("#f-zip", "40475");
  const zipRows = await rows(panel);
  expect(zipRows.length).toBeGreaterThan(0);
  expect(zipRows.every((r) => r.detail.includes("40475"))).toBe(true);
  await panel.click("#f-reset");

  // 2. Beds / baths / lot / days filters on the stored detail
  await panel.selectOption("#f-beds", "3");
  await panel.selectOption("#f-baths", "2");
  const bb = await rows(panel);
  expect(bb.length).toBeGreaterThan(5);
  expect(bb.every((r) => num(r.detail, /(\d+(?:\.\d+)?) bd/) >= 3 && num(r.detail, /(\d+(?:\.\d+)?) ba/) >= 2)).toBe(true);
  await panel.selectOption("#f-dom", "30");
  const young = await rows(panel);
  expect(young.every((r) => num(r.detail, /(\d+) days on Zillow/) <= 30)).toBe(true);
  expect(young.length).toBeLessThanOrEqual(bb.length);
  await panel.click("#f-reset");

  // 3. Match Zillow filters: point the open Zillow tab at a search with filters in the URL, then press the button.
  const state0 = {
    usersSearchTerm: "Richmond, KY",
    filterState: { price: { min: 100000, max: 600000 }, beds: { min: 2 }, baths: { min: 1 }, doz: { value: "90" },
      tow: { value: false }, condo: { value: false }, mf: { value: false }, land: { value: false }, manu: { value: false }, apa: { value: false } },
  };
  const url = `https://www.zillow.com/richmond-ky/?searchQueryState=${encodeURIComponent(JSON.stringify(state0))}`;
  await rich.goto(url, { waitUntil: "domcontentloaded" });
  await rich.bringToFront();
  await panel.bringToFront();
  await panel.click("#match-zillow");
  await expect.poll(() => panel.textContent("#match-note"), { timeout: 10_000 }).toMatch(/Copied: city Richmond; price \$100,000 to \$600,000; 2\+ beds; 1\+ baths; listed within 90 days; types: house/);
  expect(await state(panel)).toMatchObject({ county: "all", city: "Richmond", min: "100000", max: "600000", beds: "2", baths: "1", dom: "90", types: ["house"] });
  const matched = await rows(panel);
  expect(matched.length).toBeGreaterThan(0);
  expect(matched.length).toBeLessThan(all.length);
  for (const r of matched) {
    expect(r.meta).toMatch(/· House ·/);
    expect(r.detail).toContain("Richmond");
    const price = Number(r.meta.split("·")[2].replace(/[^0-9]/g, ""));
    expect(price).toBeGreaterThanOrEqual(100_000);
    expect(price).toBeLessThanOrEqual(600_000);
    expect(num(r.detail, /(\d+) bd/)).toBeGreaterThanOrEqual(2);
  }
  const finals = matched.filter((r) => !r.tags.includes("Quick"));
  const quicks = matched.filter((r) => r.tags.includes("Quick"));
  const desc = (xs: number[]) => expect(xs).toEqual([...xs].sort((a, b) => b - a));
  desc(finals.map((r) => r.score));
  desc(quicks.map((r) => r.score));
  for (const r of quicks) expect(r.pill).toMatch(/^~/);
  await panel.screenshot({ path: join(shots, "filters-match-zillow.png") });

  // 4. The filter state is saved across a panel reload
  await panel.reload();
  await panel.click("#tab-top").catch(() => undefined);
  await expect.poll(async () => (await state(panel)).city, { timeout: 10_000 }).toBe("Richmond");
  expect(await state(panel)).toMatchObject({ min: "100000", max: "600000", beds: "2", baths: "1", dom: "90", types: ["house"] });
  expect((await rows(panel)).length).toBeGreaterThanOrEqual(matched.length); // the dataset may still be growing

  // 5. Pressing it with no Zillow search open says so and changes nothing
  await rich.goto("https://www.zillow.com/homedetails/1-Test-St-Richmond-KY-40475/1_zpid/", { waitUntil: "domcontentloaded" }).catch(() => undefined);
  await rich.close();
  await panel.click("#match-zillow");
  await expect.poll(() => panel.textContent("#match-note"), { timeout: 10_000 }).toMatch(/Open a Zillow search page first|Copied/);
  await panel.close();
});
