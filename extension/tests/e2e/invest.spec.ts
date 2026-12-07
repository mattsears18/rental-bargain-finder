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
  expect(filtered.banner).toMatch(new RegExp(`^Bargain Finder: showing ${filtered.shown} of ${filtered.rows.length} on this page \\(min 0\\.90%\\) · change · show all · Scan all pages$`));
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


// ---------- Scan all pages (replayed Zillow search endpoint) ----------
function scanFixture() {
  const m = fixture("lexington-search.html").match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s)!;
  const results = JSON.parse(m[1]).props.pageProps.searchPageState.cat1.searchResults.listResults as Record<string, unknown>[];
  return (page: number, totalPages: number) =>
    JSON.stringify({
      cat1: {
        searchResults: { listResults: results.map((r, i) => ({ ...r, zpid: `${page}${String(i).padStart(3, "0")}`, id: `${page}${i}` })) },
        searchList: { totalResultCount: 900, resultsPerPage: results.length, totalPages },
      },
      categoryTotals: { cat1: { totalResultCount: 900 } },
    });
}

async function resetSettings() {
  await context.serviceWorkers()[0].evaluate(() => chrome.storage.local.remove(["investSettings", "scanCache"]));
}

const PAGINATION = `<nav class="search-pagination" data-testid="search-pagination" aria-label="Pagination"><a href="/lexington-ky/2_p/">2</a><button type="button" aria-label="Next page">Next</button></nav>`;

async function openScanPage(url: string, onSearch: (page: number, body: Record<string, unknown>) => { status: number; body: string; type?: string }): Promise<{ page: Page; requests: number[] }> {
  const html = fixture("lexington-search.html").replace("</body>", `${PAGINATION}</body>`);
  const detail = fixture("lexington-detail.html");
  const requests: number[] = [];
  const page = await context.newPage();
  await page.route("https://www.zillow.com/**", (route) => {
    const req = route.request();
    if (req.resourceType() === "document") {
      const body = req.url().includes("/homedetails/") ? detail : html;
      return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
    }
    if (req.url().includes("async-create-search-page-state") && req.method() === "PUT") {
      const body = JSON.parse(req.postData() ?? "{}") as { searchQueryState: { pagination?: { currentPage?: number }; regionSelection?: unknown } };
      const n = body.searchQueryState.pagination?.currentPage ?? 1;
      requests.push(n);
      const r = onSearch(n, body as Record<string, unknown>);
      return route.fulfill({ status: r.status, contentType: r.type ?? "application/json", body: r.body });
    }
    return route.abort();
  });
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return { page, requests };
}

async function cardLayout(page: Page, width: number) {
  return page.evaluate((w) => {
    const root = document.getElementById("bf-scan-results") as HTMLElement;
    const prev = root.style.width;
    root.style.width = `${w}px`;
    void root.offsetWidth;
    const cards = [...root.querySelectorAll<HTMLElement>(".bf-scan-card")].map((el) => el.getBoundingClientRect());
    const img = root.querySelector(".bf-scan-photo") as HTMLElement | null;
    const photo = img?.getBoundingClientRect();
    const cs = img ? getComputedStyle(img) : undefined;
    const photoW = photo?.width || img?.clientWidth || 0;
    const photoH = photo?.height || (photoW ? photoW * 10 / 16 : 0);
    root.style.width = prev;
    const row = cards.filter((c) => Math.abs(c.top - cards[0].top) < 10);
    return { cols: row.length, cardW: cards[0]?.width ?? 0, photoW, photoH, aspect: cs?.aspectRatio ?? "", maxH: cs?.maxHeight ?? "" };
  }, width);
}

test("Scan all pages: replaces Zillow's paged cards with on-page matches, hides pagination, caches, and a card opens the listing", async () => {
  test.setTimeout(120_000);
  await resetSettings();
  const make = scanFixture();
  const { page, requests } = await openScanPage("https://www.zillow.com/lexington-ky/", (n) => ({ status: 200, body: make(n, 3) }));
  await expect.poll(async () => page.locator(".bf-pill").count(), { timeout: 60_000 }).toBeGreaterThan(3);
  await expect(page.locator("#bf-search-banner [data-bf='scan']")).toHaveText("Scan all pages");
  await expect(page.locator("[data-testid='search-pagination']")).toBeVisible();
  const panel = await panelFor("lexington-ky");
  await expect(panel.locator("#scan-section")).toBeVisible();
  await expect(panel.locator("#scan-start")).toHaveText("Scan all pages");
  await expect(panel.locator("#scan-list")).toHaveCount(0);

  await page.locator("#bf-search-banner [data-bf='scan']").click();
  // as soon as the scan starts: our list is in the column, Zillow's cards and pagination are gone
  await expect(page.locator("#bf-scan-results")).toBeVisible();
  await expect(page.locator("[data-testid='search-pagination']")).toBeHidden();
  await expect(page.locator("ul.photo-cards")).toBeHidden();

  // cards appear live, before every page has been fetched
  await expect.poll(async () => page.locator("#bf-scan-results .bf-scan-card").count(), { timeout: 20_000 }).toBeGreaterThan(0);
  expect(requests.length).toBeLessThan(3);
  // loading indicator is on the page, not only in the side panel
  await expect(page.locator("#bf-scan-head .bf-scan-spinner")).toBeVisible();
  await expect(page.locator("#bf-scan-head")).toContainText(/Scanning page \d+/);
  await expect(page.locator("#bf-scan-head progress")).toBeVisible();
  await expect(page.locator("#bf-scan-head")).toContainText(/scanned · .+ match/);
  await expect(page.locator("#bf-scan-head [data-bf='stop']")).toBeVisible();
  await expect(page.locator("#bf-scan-grid .bf-scan-skel")).toBeVisible();

  await expect(panel.locator("#scan-status")).toContainText(/Scanned \d+ listings · \d+ match min 0\.9%/, { timeout: 60_000 });
  expect(requests).toEqual([1, 2, 3]);
  const rows = await page.locator("#bf-scan-results .bf-scan-card").evaluateAll((els) =>
    els.map((e) => {
      const a = e as HTMLAnchorElement;
      return {
        ratio: Number((a.querySelector(".bf-pill")?.textContent ?? "").replace(/[^0-9.]/g, "")),
        text: a.textContent ?? "",
        href: a.getAttribute("href") ?? "",
        photo: a.querySelector("img")?.getAttribute("src") ?? "",
      };
    }),
  );
  expect(rows.length).toBeGreaterThanOrEqual(3);
  expect(rows.length % 3).toBe(0);
  expect(rows.every((r) => r.ratio >= 0.9)).toBe(true);
  expect([...rows].sort((a, b) => b.ratio - a.ratio).map((r) => r.ratio)).toEqual(rows.map((r) => r.ratio));
  expect(rows[0].text).toMatch(/\$[\d,]+/);
  expect(rows[0].text).toMatch(/cash flow/);
  expect(rows[0].href).toMatch(/^https:\/\/www\.zillow\.com\/homedetails\//);
  expect(rows.some((r) => /photos\.zillowstatic\.com/.test(r.photo))).toBe(true);
  await expect(page.locator("#bf-scan-head")).toContainText(new RegExp(`Done: ${rows.length} matches across all 3 pages`));
  await expect(page.locator("#bf-scan-head .bf-scan-check")).toBeVisible();
  await expect(page.locator("#bf-scan-grid .bf-scan-skel")).toHaveCount(0);
  // 2-column grid in the usual ~415px results column; more columns when the list is wider
  const at415 = await cardLayout(page, 415);
  expect(at415.cols).toBe(2);
  expect(at415.photoH).toBeGreaterThan(80);
  expect(at415.photoH).toBeLessThanOrEqual(200);
  expect(at415.photoW).toBeLessThan(250);
  expect(at415.aspect.replace(/\s/g, "")).toBe("16/10");
  expect(at415.maxH).toBe("200px");
  expect(at415.photoH / at415.photoW).toBeCloseTo(10 / 16, 1);
  const at800 = await cardLayout(page, 800);
  expect(at800.cols).toBeGreaterThanOrEqual(3);
  const at320 = await cardLayout(page, 320);
  expect(at320.cols).toBe(1);
  // the panel keeps a short summary, not the list
  await expect(panel.locator("#scan-status")).toContainText("Matches are listed on the Zillow page");
  await expect(panel.locator("#scan-list")).toHaveCount(0);

  // Show Zillow results restores the paged cards and pagination
  await page.locator("#bf-scan-head [data-bf='show-zillow']").click();
  await expect(page.locator("#bf-scan-results")).toBeHidden();
  await expect(page.locator("[data-testid='search-pagination']")).toBeVisible();
  await expect(page.locator("ul.photo-cards")).toBeVisible();
  expect(await page.locator("[data-bf-hide='1']").count()).toBeGreaterThan(0);
  await expect(page.locator("#bf-search-banner")).toContainText("Show matches");

  await page.locator("#bf-search-banner [data-bf='show-matches']").click();
  await expect(page.locator("#bf-scan-results")).toBeVisible();
  await expect(page.locator("[data-testid='search-pagination']")).toBeHidden();

  // cached: reloading the same search shows the list without new requests
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator("#bf-scan-results .bf-scan-card")).toHaveCount(rows.length, { timeout: 60_000 });
  expect(requests).toEqual([1, 2, 3]);

  // a match card opens the Zillow listing, like a normal result card
  await page.locator("#bf-scan-results .bf-scan-card").first().click();
  await expect(page).toHaveURL(/\/homedetails\//, { timeout: 20_000 });
  await page.close();
  await panel.close();
});

test("Scan all pages: a 403 pauses the scan, keeps partial results on the page, says so, and Resume continues", async () => {
  test.setTimeout(120_000);
  await resetSettings();
  const make = scanFixture();
  let blocked = true;
  const qs = encodeURIComponent(JSON.stringify({ mapBounds: { west: -84.7, east: -84.3, south: 37.9, north: 38.2 }, filterState: { price: { max: 400000 } }, isMapVisible: true }));
  const { page, requests } = await openScanPage(`https://www.zillow.com/lexington-ky/?searchQueryState=${qs}`, (n, body) => {
    expect((body.searchQueryState as { filterState: unknown }).filterState).toEqual({ price: { max: 400000 } });
    return n === 2 && blocked ? { status: 403, body: "<html>blocked</html>", type: "text/html" } : { status: 200, body: make(n, 3) };
  });
  await expect.poll(async () => page.locator(".bf-pill").count(), { timeout: 60_000 }).toBeGreaterThan(3);
  const panel = await panelFor("searchQueryState");
  await page.locator("#bf-search-banner [data-bf='scan']").click();
  await expect(panel.locator("#scan-note")).toContainText(/blocked|human-check/i, { timeout: 60_000 });
  await expect(panel.locator("#scan-status")).toContainText("Paused at page 1");
  await expect(page.locator("#bf-scan-head")).toHaveAttribute("data-status", "blocked");
  await expect(page.locator("#bf-scan-head")).toContainText("Paused — Zillow asked for a human check");
  expect(await page.locator("#bf-scan-results .bf-scan-card").count()).toBeGreaterThan(0);
  await expect(page.locator("[data-testid='search-pagination']")).toBeHidden();
  expect(requests).toEqual([1, 2]);
  await expect(panel.locator("#scan-start")).toHaveText("Resume");
  blocked = false;
  await panel.locator("#scan-start").click();
  await expect(panel.locator("#scan-status")).toContainText(/Scanned \d+ listings/, { timeout: 60_000 });
  expect(requests).toEqual([1, 2, 2, 3]);
  await expect(page.locator("#bf-scan-head")).toContainText(/Done: \d+ matches across all 3 pages/);
  await page.close();
  await panel.close();
});
