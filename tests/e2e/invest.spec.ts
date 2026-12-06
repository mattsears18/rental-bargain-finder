import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import { badgeStats, launch, root } from "./helpers";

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

test("Top scored and This page can sort by rent-to-price; ratio is visible; missing rent sorts last", async () => {
  test.setTimeout(180_000);
  const page = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  await expect.poll(async () => (await badgeStats(page)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await panel.click("#tab-top");
  await expect.poll(async () => panel.locator("#top-rows .trow").count(), { timeout: 30_000 }).toBeGreaterThan(5);

  await panel.click("#sort-ratio");
  await expect.poll(async () => panel.getAttribute("#sort-ratio", "aria-pressed")).toBe("true");
  const ratios = await panel.evaluate(() =>
    [...document.querySelectorAll("#top-rows .trow .tratio")].map((n) => n.textContent ?? ""),
  );
  expect(ratios.length).toBeGreaterThan(3);
  expect(ratios.every((s) => /^\d+\.\d{2}%$/.test(s))).toBe(true);
  const nums = ratios.map((s) => Number(s.replace("%", "")));
  expect(nums).toEqual([...nums].sort((a, b) => b - a));
  // rows with no rent estimate, if any, are after every row that has a ratio
  const order = await panel.evaluate(() =>
    [...document.querySelectorAll("#top-rows .trow")].map((r) => ({
      ratio: r.querySelector(".tratio")?.textContent ?? null,
      none: /no rent est/.test(r.textContent ?? ""),
    })),
  );
  const lastWith = order.map((r) => !!r.ratio).lastIndexOf(true);
  const firstNone = order.findIndex((r) => r.none);
  if (firstNone >= 0) expect(firstNone).toBeGreaterThan(lastWith);

  await panel.click("#tab-page");
  await panel.locator(".page-sort[data-sort='rentRatio']").click();
  const pageRatios = await panel.evaluate(() =>
    [...document.querySelectorAll("#top-list .tratio")].map((n) => n.textContent ?? ""),
  );
  expect(pageRatios.length).toBeGreaterThan(0);
  expect(pageRatios.every((s) => /^\d+\.\d{2}%$/.test(s))).toBe(true);
  const pnums = pageRatios.map((s) => Number(s.replace("%", "")));
  expect(pnums).toEqual([...pnums].sort((a, b) => b - a));
  await panel.close();
  await page.close();
});

test("a Bargain Finder card is injected on a Zillow detail page, with rent, ratio, and a Details control", async () => {
  test.setTimeout(180_000);
  const page = await open(
    "https://www.zillow.com/homedetails/2833-Clays-Mill-Rd-Lexington-KY-40503/77557354_zpid/",
    "lexington-detail.html",
  );
  await expect
    .poll(async () => page.evaluate(() => !!document.getElementById("bargain-finder-card-host")?.shadowRoot), { timeout: 60_000 })
    .toBe(true);
  const text = await page.evaluate(() => document.getElementById("bargain-finder-card-host")!.shadowRoot!.textContent ?? "");
  expect(text).toMatch(/Bargain Finder/);
  expect(text).toMatch(/Investment/);
  expect(text).toMatch(/Est\. rent/);
  expect(text).toMatch(/\d+\.\d{2}%/); // rent-to-price
  expect(text).toMatch(/1% (pass|near|fail)/);
  expect(text).toMatch(/Details/);
  // card sits in the document near the price block when that block exists
  const placement = await page.evaluate(() => {
    const host = document.getElementById("bargain-finder-card-host")!;
    const price = document.querySelector("[data-testid='price']");
    return { floating: host.parentElement === document.body, afterPrice: !!(price && price.parentElement?.contains(host)) };
  });
  expect(placement.floating || placement.afterPrice).toBe(true);
  await page.close();
});
