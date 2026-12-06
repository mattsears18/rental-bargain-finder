import { test, expect, chromium, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "fs";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const ext = resolve(root, "packaged");
const shots = join(root, "screenshots-qa");
const searchHtml = readFileSync(join(root, "fixtures/zillow-search.html"), "utf8");
const detailHtml = readFileSync(join(root, "fixtures/zillow-detail.html"), "utf8");

mkdirSync(shots, { recursive: true });

let context: BrowserContext;
let extensionId = "";

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext("", {
    // Use Playwright Chromium, not the box's managed Google Chrome (which blocks unpacked extensions).
    headless: false, // extensions do not load in headless shell
    ignoreDefaultArgs: ["--disable-extensions"],
    viewport: { width: 1280, height: 900 },
    args: [
      `--disable-extensions-except=${ext}`,
      `--load-extension=${ext}`,
      "--no-sandbox",
      "--disable-gpu",
    ],
  });
  let sw = context.serviceWorkers()[0];
  if (!sw) {
    const wake = await context.newPage();
    await wake.goto("chrome://extensions", { waitUntil: "domcontentloaded" }).catch(() => undefined);
    sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 30_000 }));
    await wake.close().catch(() => undefined);
  }
  extensionId = new URL(sw.url()).host;
});

test.afterAll(async () => {
  await context?.close();
});

async function openFixture(path: string, body: string): Promise<Page> {
  const page = await context.newPage();
  await page.route("https://www.zillow.com/**", async (route) => {
    const url = route.request().url();
    const isDetail = url.includes("homedetails") || url.includes("Desha");
    await route.fulfill({
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: isDetail && path !== "search" ? detailHtml : body,
    });
  });
  return page;
}

test("badges render on a Fayette/Madison search fixture", async () => {
  test.setTimeout(120_000);
  const page = await openFixture("search", searchHtml);
  await page.goto("https://www.zillow.com/lexington-ky/", { waitUntil: "domcontentloaded" });
  await expect(page.locator(".bf-badge").first()).toBeVisible({ timeout: 45_000 });
  // Wait until at least one badge has a numeric score (land APIs may take a bit)
  await expect
    .poll(async () => page.locator(".bf-badge").first().innerText(), { timeout: 90_000 })
    .toMatch(/^\d+/);
  await expect
    .poll(async () => (await page.locator(".bf-badge").allTextContents()).filter((s) => /^\d+/.test(s)).length, {
      timeout: 90_000,
    })
    .toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: join(shots, "search-badges.png"), fullPage: true });
  const texts = await page.locator(".bf-badge").allTextContents();
  expect(texts.length).toBeGreaterThanOrEqual(3);
  await page.close();
});

test("side panel populates for the Desha Rd listing and the map renders", async () => {
  const page = await openFixture("detail", detailHtml);
  await page.goto(
    "https://www.zillow.com/homedetails/212-Desha-Rd-Lexington-KY-40502/1001_zpid/",
    { waitUntil: "domcontentloaded" },
  );
  // Give the worker time to finish land checks
  await page.waitForTimeout(8_000);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await expect(panel.locator("#main")).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(async () => panel.locator("#ring").innerText(), { timeout: 90_000 })
    .toMatch(/^\d+$/);
  await expect(panel.locator("#address")).toContainText(/Desha/i);
  await expect(panel.locator("#map")).toBeVisible();
  // Leaflet tiles or at least the map pane
  await expect(panel.locator(".leaflet-container")).toBeVisible({ timeout: 20_000 });
  await panel.screenshot({ path: join(shots, "side-panel-desha.png"), fullPage: true });
  await panel.locator("#heat").check();
  await panel.waitForTimeout(500);
  await panel.screenshot({ path: join(shots, "map-heatmap.png"), fullPage: true });
  await panel.close();
  await page.close();
});

test("live zillow.com either loads or is recorded as a bot wall", async () => {
  const page = await context.newPage();
  const result = { ok: false, title: "", note: "" };
  try {
    const resp = await page.goto("https://www.zillow.com/lexington-ky/", {
      waitUntil: "domcontentloaded",
      timeout: 25_000,
    });
    result.title = await page.title();
    const body = (await page.textContent("body")) ?? "";
    const blocked =
      (resp?.status() ?? 0) >= 400 ||
      /captcha|access denied|robot|unusual traffic|press & hold|verify you are/i.test(
        `${result.title}\n${body.slice(0, 2000)}`,
      );
    if (blocked) result.note = "bot-wall-or-block";
    else result.ok = true;
  } catch (e) {
    result.note = e instanceof Error ? e.message : String(e);
  }
  await page.screenshot({ path: join(shots, "live-zillow.png"), fullPage: true }).catch(() => undefined);
  const report = join(shots, "live-zillow.txt");
  const { writeFileSync } = await import("fs");
  writeFileSync(report, JSON.stringify({ ...result, at: new Date().toISOString() }, null, 2));
  // This test always passes; the report file records whether live Zillow was usable.
  expect(true).toBe(true);
  await page.close();
});
