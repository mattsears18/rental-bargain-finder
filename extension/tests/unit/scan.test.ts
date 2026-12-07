import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { listingsFromResults } from "../../src/content/adapter";
import {
  PAGE_GAP_MS,
  acsCouldMatch,
  cacheFresh,
  interpretPage,
  isCapped,
  pageBody,
  queryStateFromBody,
  queryStateFromUrl,
  runPages,
  scoreListings,
  scanCardInner,
  scanHasView,
  scanHeadCounts,
  scanHeadTitle,
  scanListTitle,
  scanProgress,
  sortScanRows,
  searchKey,
  type Cached,
  type Obj,
  type ScanDeps,
} from "../../src/lib/scan";

// Real Zillow search results (captured fixture) are the page content; paging is synthesized by renumbering zpids.
const html = readFileSync(join(__dirname, "../../fixtures/live/lexington-search.html"), "utf8");
const next = JSON.parse(html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s)![1]);
const sps = next.props.pageProps.searchPageState;
const realResults = sps.cat1.searchResults.listResults as Obj[];
const queryState = sps.queryState as Obj;

function pageJson(page: number, total = 900, perPage = 41, totalPages = 20): string {
  const results = realResults.map((r, i) => ({ ...r, zpid: `${page}${String(i).padStart(3, "0")}`, id: `${page}${i}` }));
  return JSON.stringify({ cat1: { searchResults: { listResults: results }, searchList: { totalResultCount: total, resultsPerPage: perPage, totalPages } }, categoryTotals: { cat1: { totalResultCount: total } } });
}
const ok = (text: string) => ({ status: 200, contentType: "application/json", text });

function deps(over: Partial<ScanDeps> & { fetchPage: ScanDeps["fetchPage"] }): ScanDeps & { sleeps: number[]; pages: number[] } {
  const sleeps: number[] = [];
  const pages: number[] = [];
  return {
    parse: (r) => listingsFromResults(r),
    sleep: async (ms) => void sleeps.push(ms),
    rand: () => 0.5,
    isStopped: () => false,
    onPage: (_c, info) => void pages.push(info.page),
    ...over,
    sleeps,
    pages,
  };
}

describe("search state", () => {
  it("reads the query state from the URL, a request body, and drops paging", () => {
    const qs = { mapBounds: { west: 1, east: 2, south: 3, north: 4 }, filterState: { price: { max: 200000 } }, pagination: { currentPage: 3 } };
    const url = `https://www.zillow.com/lexington-ky/?searchQueryState=${encodeURIComponent(JSON.stringify(qs))}`;
    expect(queryStateFromUrl(url)).toEqual({ mapBounds: qs.mapBounds, filterState: qs.filterState });
    expect(queryStateFromBody(JSON.stringify({ searchQueryState: qs, wants: {} }))).toEqual({ mapBounds: qs.mapBounds, filterState: qs.filterState });
    expect(queryStateFromUrl("https://www.zillow.com/lexington-ky/")).toBeUndefined();
    expect(queryStateFromBody("not json")).toBeUndefined();
  });

  it("builds the page request and keys the same search the same way regardless of page or key order", () => {
    expect(JSON.parse(pageBody(queryState, 1, 4)).searchQueryState.pagination).toEqual({});
    const b = JSON.parse(pageBody(queryState, 7, 5));
    expect(b.searchQueryState.pagination).toEqual({ currentPage: 7 });
    expect(b.searchQueryState.regionSelection).toEqual(queryState.regionSelection);
    expect(b.wants.cat1).toContain("listResults");
    const shuffled = Object.fromEntries(Object.entries(queryState).reverse());
    expect(searchKey(shuffled)).toBe(searchKey({ ...queryState, pagination: { currentPage: 4 } }));
    expect(searchKey({ ...queryState, filterState: { price: { max: 1 } } })).not.toBe(searchKey(queryState));
  });
});

describe("interpretPage", () => {
  it("reads results and totals from a real-shaped response", () => {
    const r = interpretPage(200, "application/json", pageJson(1));
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") {
      expect(r.results).toHaveLength(realResults.length);
      expect([r.totalCount, r.perPage, r.totalPages]).toEqual([900, 41, 20]);
    }
  });
  it("treats 403, captcha pages and HTML as blocked; 429 and 5xx as retryable", () => {
    expect(interpretPage(403, "text/html", "").kind).toBe("blocked");
    expect(interpretPage(200, "text/html", "<html>Press & Hold to confirm you are a human</html>").kind).toBe("blocked");
    expect(interpretPage(200, "application/json", JSON.stringify({ captchaUrl: "x" })).kind).toBe("blocked");
    expect(interpretPage(429, "", "").kind).toBe("retry");
    expect(interpretPage(503, "", "").kind).toBe("retry");
    expect(interpretPage(200, "application/json", "{ not json").kind).toBe("error");
    expect(interpretPage(200, "application/json", JSON.stringify({ cat1: {} })).kind).toBe("error");
  });
});

describe("runPages", () => {
  it("pages through every page, throttled, merging unique listings", async () => {
    const d = deps({ fetchPage: async (p) => ok(pageJson(p, 120, 41, 3)) });
    const out = await runPages(d);
    expect(out.status).toBe("done");
    expect(d.pages).toEqual([1, 2, 3]);
    expect(out.cache.complete).toBe(true);
    expect(out.cache.listings.length).toBe(realResults.length * 3);
    expect(new Set(out.cache.listings.map((l) => l.key)).size).toBe(out.cache.listings.length);
    // a gap between pages (not before the first), inside the configured window
    expect(d.sleeps).toHaveLength(2);
    for (const s of d.sleeps) {
      expect(s).toBeGreaterThanOrEqual(PAGE_GAP_MS[0]);
      expect(s).toBeLessThanOrEqual(PAGE_GAP_MS[1]);
    }
  });

  it("stops at Zillow's 20-page limit and reports the cap", async () => {
    const d = deps({ fetchPage: async (p) => ok(pageJson(p, 1500, 41, 37)) });
    const out = await runPages(d);
    expect(d.pages).toHaveLength(20);
    expect(out.cache.totalPages).toBe(20);
    expect(isCapped(out.cache)).toBe(true);
    expect(isCapped({ totalCount: 300, perPage: 41 })).toBe(false);
  });

  it("pauses on 403 and keeps the partial results, then resumes from the next page", async () => {
    let calls = 0;
    const d = deps({
      fetchPage: async (p) => {
        calls += 1;
        return p === 3 ? { status: 403, contentType: "text/html", text: "blocked" } : ok(pageJson(p, 200, 41, 5));
      },
    });
    const out = await runPages(d);
    expect(out.status).toBe("blocked");
    expect(out.message).toMatch(/Partial results kept/);
    expect(out.cache.listings.length).toBe(realResults.length * 2);
    expect(out.cache.nextPage).toBe(3);
    expect(calls).toBe(3); // no retry hammering on a 403
    const resume = deps({ fetchPage: async (p) => ok(pageJson(p, 200, 41, 5)) });
    const done = await runPages(resume, out.cache);
    expect(done.status).toBe("done");
    expect(resume.pages).toEqual([3, 4, 5]);
    expect(done.cache.listings.length).toBe(realResults.length * 5);
  });

  it("backs off and retries on 429, then succeeds; gives up with partial results after repeated failures", async () => {
    let n = 0;
    const d = deps({ fetchPage: async (p) => (p === 2 && n++ < 2 ? { status: 429, contentType: "", text: "" } : ok(pageJson(p, 82, 41, 2))) });
    const out = await runPages(d);
    expect(out.status).toBe("done");
    expect(d.sleeps.filter((s) => s >= 4000 && s < 20000)).toHaveLength(2); // two backoff waits (+ the normal page gap)
    const bad = deps({ fetchPage: async (p) => (p === 2 ? { status: 500, contentType: "", text: "" } : ok(pageJson(p, 82, 41, 2))) });
    const failed = await runPages(bad);
    expect(failed.status).toBe("error");
    expect(failed.cache.listings.length).toBe(realResults.length);
  });

  it("stops on request and ends on an empty page", async () => {
    let stop = false;
    const d = deps({ fetchPage: async (p) => ok(pageJson(p, 400, 41, 10)), isStopped: () => stop, onPage: (_c, i) => { if (i.page === 2) stop = true; } });
    const out = await runPages(d);
    expect(out.status).toBe("stopped");
    expect(out.cache.nextPage).toBe(3);
    const empty = deps({ fetchPage: async (p) => ok(p === 1 ? pageJson(1, 100, 41, 5) : JSON.stringify({ cat1: { searchResults: { listResults: [] } } })) });
    expect((await runPages(empty)).status).toBe("done");
  });
});

describe("scoring and threshold", () => {
  const listings = listingsFromResults(realResults);
  it("keeps only listings at or above the minimum, best ratio first, with cash flow", () => {
    const all = scoreListings(listings, { minRentRatio: 0 });
    const mid = scoreListings(listings, { minRentRatio: 0.009 });
    expect(mid.matched).toBeLessThan(all.matched);
    expect(mid.rows.every((r) => (r.ratio ?? 0) >= 0.009)).toBe(true);
    const ratios = mid.rows.map((r) => r.ratio!);
    expect([...ratios].sort((a, b) => b - a)).toEqual(ratios);
    for (const r of mid.rows) {
      expect(r.address).toBeTruthy();
      expect(r.url).toMatch(/^https:\/\/www\.zillow\.com\//);
      expect(typeof r.cashFlow).toBe("number");
    }
    expect(scoreListings(listings, { minRentRatio: 0.5 }).matched).toBe(0);
  });
  it("uses the census fallback rent when Zillow has none, and can list homes with no rent when asked", () => {
    const bare = { key: "x", address: "1 Main St", listPrice: 100000, lat: 38, lon: -84 };
    expect(scoreListings([bare], { minRentRatio: 0.009 }).matched).toBe(0);
    expect(scoreListings([bare], { minRentRatio: 0.009 }, { x: 1000 }).rows[0].ratioPct).toBe("1.00%");
    const shown = scoreListings([bare], { minRentRatio: 0.009, showNoRent: true });
    expect(shown.rows).toHaveLength(1);
    expect(shown.noRent).toBe(1);
  });
  it("skips census lookups that cannot reach the minimum, and honors cache freshness", () => {
    expect(acsCouldMatch({ listPrice: 150000 }, 0.009)).toBe(true);
    expect(acsCouldMatch({ listPrice: 900000 }, 0.009)).toBe(false);
    expect(acsCouldMatch({ listPrice: 900000, units: 4 }, 0.009)).toBe(true);
    const c = { at: Date.now() } as Cached;
    expect(cacheFresh(c)).toBe(true);
    expect(cacheFresh({ at: Date.now() - 7 * 3600_000 } as Cached)).toBe(false);
    expect(cacheFresh(undefined)).toBe(false);
  });
});


describe("on-page list copy and cards", () => {
  const listings = listingsFromResults(realResults);
  it("parses listing photos from the search JSON and puts them on the card", () => {
    expect(listings.some((l) => l.photoUrl && l.photoUrl.startsWith("https://photos.zillowstatic.com/"))).toBe(true);
    const scored = scoreListings(listings, { minRentRatio: 0.009 });
    const withPhoto = scored.rows.find((r) => r.photoUrl);
    expect(withPhoto).toBeTruthy();
    const html = scanCardInner(withPhoto!);
    expect(html).toContain(`src="${withPhoto!.photoUrl}"`);
    expect(html).toMatch(/\$[\d,]+/);
    expect(html).toContain(withPhoto!.address.split(",")[0]);
    expect(html).toContain(withPhoto!.ratioPct!);
    expect(html).toMatch(/cash flow/);
    if (withPhoto!.beds != null) expect(html).toContain(`${withPhoto!.beds}</b> bds`);
  });

  it("writes a clear list heading and only treats a started scan as a results view", () => {
    expect(scanListTitle({ status: "running", matched: 5, totalPages: 17, page: 8, minRatio: 0.01 })).toBe(
      "Bargain Finder: 5 matches across 8 of 17 pages so far (min 1.00%)",
    );
    expect(scanListTitle({ status: "done", matched: 23, totalPages: 17, page: 17, minRatio: 0.01 })).toBe(
      "Bargain Finder: 23 matches across all 17 pages (min 1.00%)",
    );
    expect(scanListTitle({ status: "done", matched: 1, totalPages: 3, page: 3, minRatio: 0.009 })).toBe(
      "Bargain Finder: 1 match across all 3 pages (min 0.90%)",
    );
    expect(scanHeadTitle({ status: "running", matched: 5, totalPages: 17, page: 8 })).toBe("Scanning page 9 of 17");
    expect(scanHeadTitle({ status: "done", matched: 33, totalPages: 20, page: 20 })).toBe("Done: 33 matches across all 20 pages");
    expect(scanHeadTitle({ status: "blocked", matched: 9, totalPages: 17, page: 8 })).toBe("Paused — Zillow asked for a human check");
    expect(scanHeadTitle({ status: "stopped", matched: 9, totalPages: 17, page: 8 })).toBe("Stopped at page 8 of 17");
    expect(scanProgress({ status: "running", page: 8, totalPages: 17 })).toEqual({ value: 8, max: 17 });
    expect(scanProgress({ status: "done", page: 17, totalPages: 17 })).toEqual({ value: 17, max: 17 });
    expect(scanHeadCounts({ scanned: 328, matched: 9, minRatio: 0.009 })).toBe("328 scanned · 9 matches (min 0.90%)");
    const mixed = sortScanRows([
      { key: "b", address: "b", ratio: 0.01 },
      { key: "a", address: "a", ratio: 0.02 },
      { key: "c", address: "c" },
    ]);
    expect(mixed.map((r) => r.key)).toEqual(["a", "b", "c"]);
    expect(scanHasView({ status: "idle", scanned: 0, matched: 0, page: 0 })).toBe(false);
    expect(scanHasView({ status: "running", scanned: 0, matched: 0, page: 0 })).toBe(true);
    expect(scanHasView({ status: "done", scanned: 41, matched: 2, page: 17 })).toBe(true);
    expect(scanHasView({ status: "error", scanned: 0, matched: 0, page: 0 })).toBe(false);
  });
});
