import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { readFileSync } from "fs";
import { join } from "path";
import { badgeStats, launch, root, shots } from "./helpers";

// Replays REAL Zillow search pages (fixtures/live) through the loaded extension, with the real public land-data APIs.
// Covers: provisional vs final badges, the saved dataset, the Top scored view (ranking, county/type/price filters, stale
// toggle, clear button), and that a finished score is reused when the same listing comes back in a different view.
const fixture = (name: string) => readFileSync(join(root, "fixtures/live", name), "utf8");

let context: BrowserContext;
let extensionId = "";
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => ({ context, extensionId } = await launch()));
test.afterAll(async () => context?.close());

type Obj = Record<string, any>;

/** Serve a real capture, optionally editing which listings the embedded page data holds and what they look like. */
async function open(url: string, file: string, editJson?: (listResults: Obj[]) => Obj[]): Promise<Page> {
  let html = fixture(file);
  if (editJson) {
    html = html.replace(/(<script id="__NEXT_DATA__"[^>]*>)(.*?)(<\/script>)/s, (_m, a: string, body: string, c: string) => {
      const data = JSON.parse(body);
      const sr = data.props.pageProps.searchPageState.cat1.searchResults;
      sr.listResults = editJson(sr.listResults);
      return a + JSON.stringify(data) + c;
    });
  }
  const page = await context.newPage();
  await page.route("https://www.zillow.com/**", (route) =>
    route.request().resourceType() === "document"
      ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html })
      : route.abort(),
  );
  await page.goto(url, { waitUntil: "domcontentloaded" });
  return page;
}

async function cardBadges(page: Page): Promise<Record<string, { text: string; final: boolean; state: string }>> {
  return page.evaluate(() => {
    const out: Record<string, { text: string; final: boolean; state: string }> = {};
    for (const a of document.querySelectorAll("article[id^='zpid_']")) {
      const b = a.querySelector(".bf-badge") as HTMLElement | null;
      if (b) out[a.id.replace("zpid_", "")] = { text: b.textContent ?? "", final: b.dataset.final !== "0", state: b.dataset.state ?? "" };
    }
    return out;
  });
}

async function openPanel(init?: () => void): Promise<Page> {
  const panel = await context.newPage();
  if (init) await panel.addInitScript(init);
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  return panel;
}

const rowsOf = (panel: Page) =>
  panel.evaluate(() =>
    [...document.querySelectorAll("#top-rows .trow")].map((r) => ({
      score: Number((r.querySelector(".pill")?.textContent ?? "").replace("~", "")),
      meta: r.querySelector(".tmeta")?.textContent ?? "",
      cls: r.className,
      tags: [...r.querySelectorAll(".tag")].map((t) => t.textContent ?? ""),
      href: (r.querySelector("a") as HTMLAnchorElement | null)?.href ?? "",
    })),
  );
const priceOf = (meta: string) => Number(meta.split("·")[2].replace(/[^0-9]/g, ""));

let lexFinal: Record<string, string> = {};

test("badges are clearly Quick ('~N Quick', hollow, checking…) until land checks finish, then final", async () => {
  test.setTimeout(420_000);
  const page = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  let sawProvisional = false;
  const deadline = Date.now() + 40_000;
  while (Date.now() < deadline && !sawProvisional) {
    const b = await badgeStats(page);
    if (b.provisional > 0) {
      sawProvisional = true;
      const css = await page.evaluate(() => {
        const el = document.querySelector(".bf-badge[data-final='0']") as HTMLElement;
        const cs = getComputedStyle(el);
        return {
          text: el.textContent ?? "",
          title: el.title,
          opacity: cs.opacity,
          borderStyle: cs.borderStyle,
          background: cs.backgroundColor,
          after: getComputedStyle(el, "::after").content,
          before: getComputedStyle(el, "::before").content,
        };
      });
      expect(css.text).toMatch(/^~\d+ Quick$/);
      expect(css.title).toMatch(/price and expected value only/i);
      expect(css.title).toMatch(/will change/i);
      expect(Number(css.opacity)).toBeGreaterThan(0.95);
      expect(css.borderStyle).toBe("dashed");
      expect(css.background).toMatch(/rgb\(255,\s*255,\s*255\)|#fff/i);
      expect(css.after).toContain("checking");
      expect(css.before).not.toBe("none");
      const badge = page.locator(".bf-badge[data-final='0']").first();
      await badge.scrollIntoViewIfNeeded();
      const box = await badge.boundingBox();
      if (box) await page.screenshot({ path: join(shots, "provisional-badge.png"), clip: { x: Math.max(0, box.x - 12), y: Math.max(0, box.y - 12), width: Math.min(520, box.width + 40), height: box.height + 24 } });
    }
    await page.waitForTimeout(100);
  }
  expect(sawProvisional, "a provisional badge was shown before the land checks finished").toBe(true);

  // Every on-screen card ends up final (solid color, no 'Quick' or 'checking…') once its land and slope checks are done or have failed.
  await expect
    .poll(async () => { const b = await badgeStats(page); return b.badges === b.cards && b.provisional === 0 && b.pending === 0; }, { timeout: 360_000 })
    .toBe(true);
  const cards = await cardBadges(page);
  lexFinal = Object.fromEntries(Object.entries(cards).map(([z, v]) => [z, v.text]));
  expect(Object.keys(lexFinal).length).toBeGreaterThanOrEqual(9);
  for (const v of Object.values(cards)) {
    expect(v.final, `${v.text} should be final`).toBe(true);
    expect(v.text, "finished badges do not say Quick").not.toMatch(/Quick/);
  }
  const solid = page.locator(".bf-badge[data-final='1'][data-state='scored']").first();
  await solid.scrollIntoViewIfNeeded();
  const sb = await solid.boundingBox();
  if (sb) await page.screenshot({ path: join(shots, "final-badge.png"), clip: { x: Math.max(0, sb.x - 12), y: Math.max(0, sb.y - 12), width: Math.min(520, sb.width + 40), height: sb.height + 24 } });
  await page.close();
});

test("Top scored view: ranked, filterable by county / type / price, stale hidden by default, clearable", async () => {
  test.setTimeout(300_000);
  // Bring Richmond's listings in too (only the quick, no-network scores are needed for these checks).
  const rich = await open("https://www.zillow.com/richmond-ky/", "richmond-search.html");
  await expect.poll(async () => (await badgeStats(rich)).scored, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);

  const panel = await openPanel();
  await panel.click("#tab-top");
  await expect.poll(async () => (await rowsOf(panel)).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(40);
  const all = await rowsOf(panel);
  console.log("top rows", all.length, "first", JSON.stringify(all[0]));

  // finals first, then by score; each row links to Zillow and carries price, gap and reason
  const finals = all.filter((r) => !r.tags.includes("Quick") && !r.cls.includes("prov"));
  const quicks = all.filter((r) => r.tags.includes("Quick") || r.cls.includes("prov"));
  const desc = (xs: number[]) => expect(xs).toEqual([...xs].sort((a, b) => b - a));
  desc(finals.map((r) => r.score));
  desc(quicks.map((r) => r.score));
  if (finals.length && quicks.length) expect(all.findIndex((r) => r.tags.includes("Quick"))).toBeGreaterThan(all.findIndex((r) => !r.tags.includes("Quick") && !r.cls.includes("prov")));
  for (const r of quicks) {
    expect(r.tags).toContain("Quick");
  }
  for (const r of all.slice(0, 10)) {
    expect(r.href).toMatch(/^https:\/\/www\.zillow\.com\//);
    expect(r.meta).toMatch(/(Fayette|Madison) · .+ · \$[\d,]+ · (\d+% (under|over) expected|at expected price)/);
  }
  expect(all.some((r) => r.meta.startsWith("Fayette"))).toBe(true);
  expect(all.some((r) => r.meta.startsWith("Madison"))).toBe(true);
  await panel.screenshot({ path: join(shots, "top-scored-view.png") });

  // county filter
  await panel.selectOption("#f-county", "madison");
  const mad = await rowsOf(panel);
  expect(mad.length).toBeGreaterThan(0);
  expect(mad.every((r) => r.meta.startsWith("Madison"))).toBe(true);
  await panel.screenshot({ path: join(shots, "top-scored-madison.png") });
  await panel.selectOption("#f-county", "fayette");
  const fay = await rowsOf(panel);
  expect(fay.length).toBeGreaterThan(0);
  expect(fay.every((r) => r.meta.startsWith("Fayette"))).toBe(true);
  await panel.selectOption("#f-county", "all");

  // type filter
  await panel.check("#f-type-house");
  const houses = await rowsOf(panel);
  expect(houses.length).toBeGreaterThan(0);
  expect(houses.every((r) => /· House ·/.test(r.meta))).toBe(true);
  await panel.uncheck("#f-type-house");

  // price range
  await panel.fill("#f-min", "250000");
  await panel.fill("#f-max", "400000");
  const ranged = await rowsOf(panel);
  expect(ranged.length).toBeGreaterThan(0);
  expect(ranged.every((r) => priceOf(r.meta) >= 250_000 && priceOf(r.meta) <= 400_000)).toBe(true);
  await panel.click("#f-reset");
  expect((await rowsOf(panel)).length).toBeGreaterThanOrEqual(all.length); // the dataset keeps growing while pages score

  // the map shows the top listings, coloured by score
  await expect.poll(() => panel.locator(".leaflet-interactive").count(), { timeout: 20_000 }).toBeGreaterThan(10);
  expect(await panel.locator("#map-count").textContent()).toMatch(/top \d+ plotted/);

  // stale: ten days later nothing has been seen for 7+ days, so everything is hidden until the toggle is on
  const later = await openPanel(() => {
    const real = Date.now;
    Date.now = () => real() + 10 * 24 * 3600 * 1000;
  });
  await later.click("#tab-top");
  await expect.poll(async () => (await later.textContent("#top-summary")) ?? "", { timeout: 20_000 }).toMatch(/stale hidden/);
  expect((await rowsOf(later)).length).toBe(0);
  await later.check("#f-stale");
  const stale = await rowsOf(later);
  expect(stale.length).toBeGreaterThanOrEqual(all.length);
  expect(stale.every((r) => r.tags.some((t) => /^stale · seen 10 days ago$/.test(t)))).toBe(true);
  await later.screenshot({ path: join(shots, "top-scored-stale.png") });
  await later.close();

  // clear: needs two clicks, then the dataset is empty in the view and in storage
  await panel.click("#clear-saved");
  expect((await rowsOf(panel)).length).toBeGreaterThanOrEqual(all.length); // first click only arms it
  await panel.click("#clear-saved");
  await expect.poll(async () => (await rowsOf(panel)).length, { timeout: 10_000 }).toBe(0);
  expect(await panel.evaluate(async () => (await chrome.storage.local.get("saved")).saved)).toBeUndefined();
  expect(await panel.textContent("#top-summary")).toMatch(/Nothing saved yet/);
  await panel.close();
  await rich.close();
});

test("a finished score is reused when the same listings come back in a different view", async () => {
  test.setTimeout(420_000);
  // New view: same listings, different sibling set (every neighbour looks stale, reversed order), so the old viewport-median
  // logic would have shifted scores. Final scores must come back identical, immediately, with no "checking…".
  const sibling = (r: Obj[]) =>
    [...r].reverse().map((x) =>
      Object.keys(lexFinal).includes(String(x.zpid)) ? x : { ...x, hdpData: { homeInfo: { ...x.hdpData.homeInfo, daysOnZillow: 900 } } },
    );
  const second = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html", sibling);
  await expect.poll(async () => (await badgeStats(second)).badges, { timeout: 30_000 }).toBeGreaterThanOrEqual(9);
  await expect.poll(async () => { const b = await badgeStats(second); return b.badges === b.cards && b.pending === 0; }, { timeout: 120_000 }).toBe(true);
  const again = await cardBadges(second);
  let compared = 0;
  const changed: string[] = [];
  for (const [zpid, text] of Object.entries(lexFinal)) {
    // Cards whose first pass had a check fail are retried later by design; only clean finals are promised to be reused.
    if (!again[zpid]) continue;
    if (again[zpid].text !== text) changed.push(`${zpid}: "${text}" -> "${again[zpid].text}"`);
    else compared++;
  }
  console.log("same score in a different view:", compared, "cards; changed:", JSON.stringify(changed));
  // The in-memory finished scores (the dataset was cleared in the previous test) must be reused: nothing may change.
  expect(changed, "every card kept its score in the new view").toEqual([]);
  expect(compared).toBeGreaterThanOrEqual(9);
  await second.close();
});

test("final scores survive an extension restart and are reused (stored, not recomputed)", async () => {
  test.setTimeout(300_000);
  // Re-score a few listings cleanly first (the clear above emptied the store), then restart the extension.
  const first = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  await expect.poll(async () => { const b = await badgeStats(first); return b.badges === b.cards && b.provisional === 0 && b.pending === 0; }, { timeout: 240_000 }).toBe(true);
  const before = await cardBadges(first);
  await first.close();
  const panel = await openPanel();
  await expect.poll(async () => panel.evaluate(async () => Object.keys((await chrome.storage.local.get("finals")).finals ?? {}).length), { timeout: 30_000 }).toBeGreaterThanOrEqual(3);
  const stored = await panel.evaluate(async () => Object.keys((await chrome.storage.local.get("finals")).finals ?? {}));
  console.log("stored finals before restart:", stored.length);

  // Stop the service worker (what Chrome does when it idles out): its in-memory state is lost, chrome.storage stays.
  const cdp = await context.newCDPSession(panel);
  await cdp.send("ServiceWorker.enable");
  const stopped = new Promise<void>((resolve) =>
    cdp.on("ServiceWorker.workerVersionUpdated", (e) => e.versions.some((v) => v.runningStatus === "stopped") && resolve()),
  );
  await cdp.send("ServiceWorker.stopAllWorkers");
  await stopped;
  const afterRestart = await panel.evaluate(async () => (await chrome.runtime.sendMessage({ type: "GET_DEBUG" })).analyses.length);
  expect(afterRestart, "a fresh service worker knows no analyses until pages report them").toBe(0);
  await panel.close().catch(() => undefined);

  const second = await open("https://www.zillow.com/lexington-ky/", "lexington-search.html");
  await expect.poll(async () => (await badgeStats(second)).badges, { timeout: 60_000 }).toBeGreaterThanOrEqual(9);
  // Cards with a stored final come back already final and unchanged: no provisional phase at all.
  await expect.poll(async () => { const c = await cardBadges(second); return Object.entries(c).filter(([z]) => stored.includes(`zpid:${z}`)).length; }, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
  const after = await cardBadges(second);
  let reused = 0;
  for (const [zpid, v] of Object.entries(after)) {
    if (!stored.includes(`zpid:${zpid}`)) continue;
    expect(v.final, `${zpid} came back final`).toBe(true);
    expect(v.text, `${zpid} same score after restart`).toBe(before[zpid].text);
    reused++;
  }
  console.log("reused after restart:", reused, "of", Object.keys(after).length, "cards");
  expect(reused).toBeGreaterThanOrEqual(1);
  await second.close();
});
