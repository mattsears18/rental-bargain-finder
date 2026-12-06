import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import { badgeStats, launch, root } from "./helpers";

// Acceptance: if Zillow and the panel just sit open, every scorable listing the panel is showing
// eventually gets a final score — including listings that are no longer on the current Zillow page.
// The bug: only the clicked (current) listing was finished; the background queue stalled and off-page
// work was dropped. We never click the Lexington cards after leaving that search.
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

const savedRows = (panel: Page) =>
  panel.evaluate(async () => {
    const saved = ((await chrome.storage.local.get("saved")).saved ?? {}) as Record<
      string,
      { address?: string; final: boolean; score: number; county: string }
    >;
    return Object.entries(saved).map(([key, r]) => ({ key, ...r }));
  });

test("off-page provisional listings reach a final score without being clicked", async () => {
  test.setTimeout(480_000);
  const lex = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  await expect.poll(async () => (await badgeStats(lex)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);
  const lexKeys = await lex.evaluate(() =>
    [...document.querySelectorAll("article[id^='zpid_']")].map((a) => `zpid:${a.id.replace("zpid_", "")}`),
  );
  expect(lexKeys.length).toBeGreaterThanOrEqual(9);
  // Leave Lexington: these keys are no longer on the current Zillow page. Do not click them.
  await lex.close();
  const rich = await open("https://www.zillow.com/richmond-ky/", "richmond-search.html");
  await expect.poll(async () => (await badgeStats(rich)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(5);

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await panel.click("#tab-top");

  await expect
    .poll(
      async () => {
        const rows = await savedRows(panel);
        const watched = rows.filter((r) => lexKeys.includes(r.key) && r.score >= 0);
        const final = watched.filter((r) => r.final);
        return { watched: watched.length, final: final.length };
      },
      { timeout: 420_000 },
    )
    .toMatchObject({ watched: expect.any(Number) });

  await expect
    .poll(
      async () => {
        const rows = await savedRows(panel);
        const watched = rows.filter((r) => lexKeys.includes(r.key) && r.score >= 0);
        if (watched.length < 5) return `only ${watched.length} lex listings saved`;
        const pending = watched.filter((r) => !r.final);
        return pending.length === 0 ? "all final" : pending.map((r) => r.key).join(",");
      },
      { timeout: 420_000 },
    )
    .toBe("all final");

  const rows = await savedRows(panel);
  const watched = rows.filter((r) => lexKeys.includes(r.key) && r.score >= 0);
  expect(watched.length).toBeGreaterThanOrEqual(5);
  expect(watched.every((r) => r.final), "every scored Lexington listing became final without being clicked").toBe(true);
  expect(rows.some((r) => r.county === "madison" && r.score >= 0)).toBe(true);
  await panel.close();
  await rich.close();
});
