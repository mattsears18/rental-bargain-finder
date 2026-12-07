import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import { launch, root, shots } from "./helpers";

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
    route.request().resourceType() === "document" ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }) : route.abort(),
  );
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return page;
}

async function tabIdOf(urlPart: string): Promise<number> {
  const sw = context.serviceWorkers()[0];
  return sw.evaluate(async (part) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((t) => t.url?.includes(part))!.id!;
  }, urlPart);
}

async function panelFor(urlPart: string): Promise<Page> {
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${await tabIdOf(urlPart)}`);
  return panel;
}

const DETAIL = "https://www.zillow.com/homedetails/2833-Clays-Mill-Rd-Lexington-KY-40503/77557354_zpid/";

test("search cards get a small rent-ratio pill from page data only, none without rent, and no old score badges", async () => {
  test.setTimeout(120_000);
  const page = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  await expect.poll(async () => page.locator(".bf-pill").count(), { timeout: 60_000 }).toBeGreaterThan(3);
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("article[id^='zpid_'], article[data-testid='property-card']")];
    return {
      cards: cards.length,
      pills: [...document.querySelectorAll(".bf-pill")].map((p) => ({ text: p.textContent ?? "", tone: (p as HTMLElement).dataset.tone })),
      perCard: cards.map((c) => c.querySelectorAll(".bf-pill").length),
      oldBadges: document.querySelectorAll(".bf-badge").length,
    };
  });
  expect(info.pills.every((p) => /^\d+\.\d{2}%( ✓)?$/.test(p.text))).toBe(true);
  expect(info.pills.filter((p) => p.tone === "pass").every((p) => p.text.endsWith("✓"))).toBe(true);
  expect(Math.max(...info.perCard)).toBe(1);
  expect(info.oldBadges).toBe(0);
  // search pages never create a "current property" for the panel
  const panel = await panelFor("lexington-ky");
  await expect(panel.locator("#empty")).toBeVisible();
  await expect(panel.locator("#empty-text")).toHaveText("Open a listing on Zillow to see its numbers.");
  await expect(panel.locator("#property")).toBeHidden();
  // lists, tabs, filters and maps are gone from the panel
  expect(await panel.locator("#top-view, .tabs, #f-county, #map-wrap, #results").count()).toBe(0);
  // search-filter settings are visible on a search page (defaults: on, 0.90%, hide no-rent)
  await expect(panel.locator("#search-filter")).toBeVisible();
  await expect(panel.locator("#filter-on")).toBeChecked();
  await expect(panel.locator("#min-ratio")).toHaveValue("0.9");
  await expect(panel.locator("#show-no-rent")).not.toBeChecked();

  const filtered = await page.evaluate(() => {
    const cards = [...document.querySelectorAll("article[id^='zpid_'], article[data-testid='property-card']")];
    const rows = cards.map((c) => {
      const box = (c.closest("li") ?? c) as HTMLElement;
      const pill = c.querySelector(".bf-pill")?.textContent ?? "";
      const ratio = pill ? Number(pill.replace(/[^0-9.]/g, "")) : null;
      return { hidden: box.classList.contains("bf-hidden"), display: getComputedStyle(box).display, ratio, hasPill: !!pill };
    });
    const banner = document.getElementById("bf-search-banner")?.textContent ?? "";
    return { rows, banner, hidden: rows.filter((r) => r.hidden).length, shown: rows.filter((r) => !r.hidden).length };
  });
  expect(filtered.banner).toMatch(new RegExp(`^Bargain Finder: showing ${filtered.shown} of ${filtered.rows.length} on this page \\(min 0\\.90%\\) · change · show all$`));
  expect(filtered.shown + filtered.hidden).toBe(filtered.rows.length);
  expect(filtered.hidden).toBeGreaterThan(0);
  for (const r of filtered.rows) {
    if (r.hidden) {
      expect(r.display).toBe("none");
      if (r.hasPill) expect(r.ratio!).toBeLessThan(0.9);
    } else {
      expect(r.display).not.toBe("none");
      expect(r.hasPill).toBe(true);
      expect(r.ratio!).toBeGreaterThanOrEqual(0.9);
    }
  }

  await page.screenshot({ path: join(shots, "v2-search-filter.png") });

  // Zillow's utility classes use !important display; the filter must still hide those cards.
  await page.addStyleTag({ content: 'li, article, .c11n_list__item, [data-testid="property-card"] { display: grid !important; }' });
  await expect.poll(async () => page.evaluate(() => {
    const hidden = [...document.querySelectorAll('[data-bf-hide="1"]')];
    return hidden.length > 0 && hidden.every((n) => getComputedStyle(n).display === "none");
  })).toBe(true);


  // "show all" reveals every card without changing the saved setting; "hide below" puts the filter back
  await page.locator("#bf-search-banner [data-bf='show-all']").click();
  await expect.poll(async () => page.locator(".bf-hidden").count()).toBe(0);
  await expect(page.locator("#bf-search-banner")).toContainText(`showing all ${filtered.rows.length} on this page`);
  await expect(panel.locator("#filter-on")).toBeChecked();
  await page.locator("#bf-search-banner [data-bf='hide']").click();
  await expect.poll(async () => page.locator(".bf-hidden").count()).toBe(filtered.hidden);

  // changing the threshold in the panel applies live, without a reload
  await panel.locator("#min-ratio").fill("0");
  await panel.locator("#min-ratio").dispatchEvent("change");
  await panel.locator("#show-no-rent").check();
  await expect.poll(async () => page.locator(".bf-hidden").count()).toBe(0);
  await expect(page.locator("#bf-search-banner")).toContainText("min 0.00%");
  await panel.locator("#filter-on").uncheck();
  await expect.poll(async () => page.locator("#bf-search-banner").count()).toBe(0);
  await expect.poll(async () => page.locator(".bf-hidden").count()).toBe(0);

  await panel.close();
  await page.screenshot({ path: join(shots, "v2-search-pills.png") });
  await page.close();
});

test("a listing page shows the investor card (ratio first, flood last, no soil/septic/slope) and the panel shows that one property", async () => {
  test.setTimeout(180_000);
  const page = await open(DETAIL, "lexington-detail.html");
  const host = page.locator("#bargain-finder-card-host");
  await expect.poll(async () => page.evaluate(() => !!document.getElementById("bargain-finder-card-host")?.shadowRoot?.textContent?.includes("rent / price")), { timeout: 60_000 }).toBe(true);
  // flood result lands in the card
  await expect
    .poll(async () => page.evaluate(() => document.getElementById("bargain-finder-card-host")!.shadowRoot!.textContent ?? ""), { timeout: 90_000 })
    .toMatch(/Flood: (Zone|unavailable|no FEMA)/);
  const text = await page.evaluate(() => document.getElementById("bargain-finder-card-host")!.shadowRoot!.textContent ?? "");
  const order = ["rent / price", "1% ", "Est. rent", "Cash flow", "Cash-on-cash", "Cap rate", "Max offer for 1%", "5-yr IRR", "Flood:"].map((s) => text.indexOf(s));
  expect(order.every((i) => i >= 0)).toBe(true);
  expect([...order].sort((a, b) => a - b)).toEqual(order);
  expect(text).toMatch(/\d\.\d{2}%/);
  expect(text).toMatch(/Zillow Rent Zestimate/);
  expect(text).toMatch(/5-yr IRR \d+% \(\d+%–\d+%\)/);
  expect(text).toContain("Cash flow details");
  const cfOpen = await page.evaluate(() => (document.getElementById("bargain-finder-card-host")!.shadowRoot!.querySelector("details.cf-details") as HTMLDetailsElement | null)?.open);
  expect(cfOpen).toBe(false);

  expect(text).not.toMatch(/septic|soil|slope|Bargain score|Quick/i);
  expect(await host.count()).toBe(1);
  await host.screenshot({ path: join(shots, "v2-detail-card.png") });

  const panel = await panelFor("homedetails");
  await expect(panel.locator("#property")).toBeVisible();
  await expect(panel.locator("#empty")).toBeHidden();
  await expect(panel.locator("#address")).toContainText("Clays Mill");
  // 2,110 rent on the listed price: the hero ratio, tag, rent and price
  const ratio = (await panel.locator("#ratio").textContent())!;
  expect(ratio).toMatch(/^\d\.\d{2}%$/);
  await expect(panel.locator("#onepct")).toHaveText(/1% (pass ✓|near|fail)/);
  await expect(panel.locator("#rent")).toContainText("$2,110");
  await expect(panel.locator("#rent-source")).toContainText("Zillow Rent Zestimate");
  await expect(panel.locator("#list-price")).toContainText("$");
  await expect(panel.locator("#grade")).toHaveText(/Grade [A-F]/);
  for (const k of ["Monthly cash flow", "Cash-on-cash", "Cap rate", "Gross yield", "GRM", "Price / sqft", "Cash needed", "To hit 1%", "cash flow"]) {
    await expect(panel.locator("#property")).toContainText(k);
  }
  // 5-year hold section: right under the hero, before the investor numbers
  await expect(panel.locator("#hold")).toBeVisible();
  await expect(panel.locator("#irr")).toHaveText(/^-?\d+\.\d%$/);
  await expect(panel.locator("#irr-range")).toContainText("conservative");
  await expect(panel.locator("#hold")).toContainText("Total profit");
  await expect(panel.locator("#hold")).toContainText("Equity multiple");
  await expect(panel.locator("#scenarios tbody tr")).toHaveCount(3);
  await expect(panel.locator("#appr-text")).toContainText("ZIP 40503");
  await expect(panel.locator("#appr-text")).toContainText("expected");
  expect(await panel.locator("#split-bar span").count()).toBe(3);
  const holdOrder = await panel.evaluate(() => {
    const ids = ["hero", "hold", "stats-section"].map((id) => document.getElementById(id)!);
    return ids.every((n, i) => i === 0 || !!(ids[i - 1].compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  expect(holdOrder).toBe(true);
  await expect(panel.locator("#cf-details-wrap details.cf-details")).toBeVisible();
  expect(await panel.locator("#cf-details-wrap details.cf-details").getAttribute("open")).toBeNull();
  const cfBefore = (await panel.locator("#stats").textContent())!;
  await panel.locator("#hoa").fill("250");
  await panel.locator("#hoa").dispatchEvent("change");
  await expect.poll(async () => panel.locator("#stats").textContent()).not.toBe(cfBefore);
  await panel.locator("#hold-reset").click();
  // an offer price and an appreciation override change the model for this property
  const irrBefore = (await panel.locator("#irr").textContent())!;
  await panel.locator("#offer").fill("250000");
  await panel.locator("#offer").dispatchEvent("change");
  await expect.poll(async () => panel.locator("#irr").textContent()).not.toBe(irrBefore);
  await panel.locator("#appr").fill("1");
  await panel.locator("#appr").dispatchEvent("change");
  await expect(panel.locator("#appr-text")).toContainText("Your appreciation setting");
  await panel.locator("#hold-reset").click();
  await expect(panel.locator("#appr-text")).toContainText("ZIP 40503");
  // flood shows in the hero and in Deal risks; soils/septic are gone entirely
  await expect.poll(async () => panel.locator("#flood").textContent(), { timeout: 90_000 }).toMatch(/Flood: (Zone|unavailable|no FEMA)/);
  await expect(panel.locator("#risks")).toContainText("Flood zone");
  await expect(panel.locator("#property")).toContainText("Price signals");
  // Assumptions sit directly under Cash flow details, then Deal risks and Price signals.
  const following = await panel.evaluate(() => {
    const ids = ["cf-details-wrap", "settings", "risks", "signals"];
    const nodes = ids.map((id) => document.getElementById(id));
    if (nodes.some((n) => !n)) return false;
    return nodes.every((n, i) => i === 0 || !!(nodes[i - 1]!.compareDocumentPosition(n!) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  expect(following).toBe(true);

  expect((await panel.locator("body").textContent())!).not.toMatch(/septic|soils?\b/i);
  // editable assumptions change the numbers and persist
  const before = (await panel.locator("#stats").textContent())!;
  const down = panel.locator("#fields input[data-key='downPaymentPct']");
  await panel.locator("#settings summary").click();
  await down.fill("5");
  await down.dispatchEvent("change");
  await expect.poll(async () => panel.locator("#stats").textContent()).not.toBe(before);
  const saved = await panel.evaluate(() => chrome.storage.local.get("investSettings"));
  expect((saved.investSettings as { downPaymentPct: number }).downPaymentPct).toBeCloseTo(0.05, 6);
  // the card on the page follows the same assumptions
  await expect
    .poll(async () => page.evaluate(() => document.getElementById("bargain-finder-card-host")!.shadowRoot!.textContent ?? ""))
    .not.toBe(text);
  await panel.screenshot({ path: join(shots, "v2-detail-panel.png"), fullPage: true });
  await panel.locator("#reset").click();
  await panel.close();

  // SPA re-render: Zillow wiping our node gets it back
  await page.evaluate(() => document.getElementById("bargain-finder-card-host")?.remove());
  await expect(host).toHaveCount(1, { timeout: 15_000 });
  await page.close();
});

test("a listing with no rent estimate says so and still shows the flood zone", async () => {
  test.setTimeout(120_000);
  const page = await open("https://www.zillow.com/homedetails/289-Turner-Rdg-Richmond-KY-40475/105886046_zpid/", "richmond-detail.html");
  await expect.poll(async () => page.evaluate(() => !!document.getElementById("bargain-finder-card-host")?.shadowRoot), { timeout: 60_000 }).toBe(true);
  await expect
    .poll(async () => page.evaluate(() => document.getElementById("bargain-finder-card-host")!.shadowRoot!.textContent ?? ""), { timeout: 90_000 })
    .toMatch(/Flood: (Zone|unavailable|no FEMA)/);
  const text = await page.evaluate(() => document.getElementById("bargain-finder-card-host")!.shadowRoot!.textContent ?? "");
  // either no rent at all, or the low-confidence census fallback: never a fabricated Zillow figure
  expect(/No rent estimate/.test(text) || /ACS tract median rent/.test(text)).toBe(true);
  expect(text).not.toMatch(/septic|soil|slope/i);
  await page.close();
});
