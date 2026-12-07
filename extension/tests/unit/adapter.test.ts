import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { JSDOM } from "jsdom";

// These pages are REAL zillow.com server responses captured with scripts/capture-live.mjs (not hand-made markup).
const fx = (name: string) => join(__dirname, "../../fixtures/live", name);

async function load(file: string, url: string, mutate?: (doc: Document) => void) {
  const dom = new JSDOM(readFileSync(fx(file), "utf8"), { url });
  mutate?.(dom.window.document);
  Object.assign(globalThis, { document: dom.window.document, location: dom.window.location });
  vi.resetModules();
  return (await import("../../src/content/adapter")).readPage();
}

describe("adapter on real Zillow markup", () => {
  beforeEach(() => vi.resetModules());

  for (const [label, file, url] of [
    ["Lexington search", "lexington-search.html", "https://www.zillow.com/lexington-ky/"],
    ["Richmond search", "richmond-search.html", "https://www.zillow.com/richmond-ky/"],
  ] as const) {
    it(`${label}: reads every listing from the embedded JSON plus the cards`, async () => {
      if (!existsSync(fx(file))) return;
      const snap = await load(file, url);
      expect(snap.results.length).toBeGreaterThanOrEqual(40);
      expect(snap.source?.fresh).toBe(true);
      expect(snap.source?.dom).toBeGreaterThanOrEqual(5);
      const withCoords = snap.results.filter((l) => l.lat != null && l.lon != null);
      expect(withCoords.length).toBe(snap.results.length);
      for (const l of snap.results) {
        expect(l.zpid).toMatch(/^\d+$/);
        expect(l.listPrice).toBeGreaterThan(10_000);
        expect(l.address).toMatch(/KY/);
      }
      expect(snap.results.filter((l) => l.zestimate).length).toBeGreaterThan(20);
      expect(snap.results.filter((l) => l.daysOnMarket != null).length).toBeGreaterThan(20);
      // Every DOM card key must exist in results (so badges can be matched to scores).
      const keys = new Set(snap.results.map((l) => l.key));
      for (const el of document.querySelectorAll("article[id^='zpid_']")) {
        expect(keys.has(`zpid:${el.id.replace("zpid_", "")}`)).toBe(true);
      }
    });
  }

  it("Lexington search: a known listing parses to its real values", async () => {
    const snap = await load("lexington-search.html", "https://www.zillow.com/lexington-ky/");
    const l = snap.results.find((r) => r.zpid === "77557354")!;
    expect(l.address).toBe("2833 Clays Mill Rd, Lexington, KY 40503");
    expect(l.listPrice).toBe(300000);
    expect(l.zestimate).toBe(288900);
    expect(l.daysOnMarket).toBe(2);
    expect(l.livingAreaSqft).toBe(1428);
    expect(l.lat).toBeCloseTo(38.011593, 5);
    expect(l.lotAcres).toBeCloseTo(0.2812, 3);
  });

  it("Lexington detail: reads the property from gdpClientCache", async () => {
    const snap = await load("lexington-detail.html", "https://www.zillow.com/homedetails/2833-Clays-Mill-Rd-Lexington-KY-40503/77557354_zpid/");
    const c = snap.current!;
    expect(c.zpid).toBe("77557354");
    expect(c.listPrice).toBe(300000);
    expect(c.zestimate).toBe(288900);
    expect(c.daysOnMarket).toBe(2);
    expect(c.lat).toBeCloseTo(38.011593, 5);
    expect(c.lotAcres).toBeCloseTo(0.2812, 3);
    expect(c.description).toMatch(/original-owner/);
  });

  it("Richmond detail: reads the property from gdpClientCache", async () => {
    if (!existsSync(fx("richmond-detail.html"))) return;
    const snap = await load("richmond-detail.html", "https://www.zillow.com/homedetails/289-Turner-Rdg-Richmond-KY-40475/105886046_zpid/");
    const c = snap.current!;
    expect(c.zpid).toBe("105886046");
    expect(c.listPrice).toBeGreaterThan(10_000);
    expect(c.lat).toBeGreaterThan(37);
    // Embedded history has no events: the run after the June 2025 sale is the current listing.
    expect(c.originalList).toBe(315000);
    expect(c.priceCuts?.map((x) => x.amount)).toEqual([16000, 4100]);
    expect(c.daysOnMarket).toBeGreaterThan(90);
  });

  it("price-history table cells like \"$200,000+60%\" parse to the first dollar amount", async () => {
    const snap = await load("lexington-detail.html", "https://www.zillow.com/homedetails/2833-Clays-Mill-Rd-Lexington-KY-40503/77557354_zpid/", (doc) => {
      const t = doc.createElement("table");
      t.innerHTML = "<thead><tr><th>Date</th><th>Event</th><th>Price</th></tr></thead><tbody>" +
        "<tr><td>9/1/2026</td><td>Listed for sale</td><td>$320,000+60%</td></tr>" +
        "<tr><td>11/1/2026</td><td>Price change</td><td>$300,000-6.3%$150/sqft</td></tr>" +
        "<tr><td>5/1/2010</td><td>Sold</td><td>$200,000</td></tr></tbody>";
      doc.body.appendChild(t);
    });
    const c = snap.current!;
    expect(c.originalList).toBe(320000);
    expect(c.priceCuts?.map((x) => x.amount)).toEqual([20000]);
  });

  it("detects a stale JSON page after an SPA navigation and falls back to the cards on screen", async () => {
    const dom = new JSDOM(readFileSync(fx("lexington-search.html"), "utf8"), { url: "https://www.zillow.com/lexington-ky/" });
    Object.assign(globalThis, { document: dom.window.document, location: dom.window.location });
    vi.resetModules();
    const { readPage } = await import("../../src/content/adapter");
    const first = readPage();
    expect(first.results.length).toBeGreaterThanOrEqual(40);
    // Simulate a map pan: URL changes and the cards on screen are replaced by cards the JSON never listed.
    dom.reconfigure({ url: "https://www.zillow.com/lexington-ky/?searchQueryState=%7B%22pagination%22%3A%7B%22currentPage%22%3A2%7D%7D" });
    const list = document.querySelector("article[id^='zpid_']")!.parentElement!;
    document.querySelectorAll("article[id^='zpid_']").forEach((n) => n.remove());
    const art = document.createElement("article");
    art.id = "zpid_999";
    art.setAttribute("data-testid", "property-card");
    art.setAttribute(
      "data-hdp-srp-context",
      encodeURIComponent(JSON.stringify({ zpid: "999", homeInfo: { zpid: 999, price: 123000, latitude: 38.0, longitude: -84.5, streetAddress: "1 New St", city: "Lexington", state: "KY", zipcode: "40502" } })),
    );
    list.appendChild(art);
    const second = readPage();
    expect(second.results.map((r) => r.zpid)).toEqual(["999"]);
    expect(second.source?.fresh).toBe(false);
  });
});

describe("listing modal opened over a search", () => {
  it("takes lat/lon, rent Zestimate and price from the search data seen earlier when the page itself has no detail JSON", async () => {
    const dom = new JSDOM(readFileSync(fx("lexington-search.html"), "utf8"), { url: "https://www.zillow.com/lexington-ky/" });
    Object.assign(globalThis, { document: dom.window.document, location: dom.window.location });
    vi.resetModules();
    const { readPage } = await import("../../src/content/adapter");
    const search = readPage();
    const withRent = search.results.find((l) => l.rentZestimate && l.lat != null && l.listPrice)!;
    expect(withRent).toBeDefined();
    // Zillow opens the modal by changing the URL to the listing's homedetails page; the JSON in the page is still the search's.
    dom.reconfigure({ url: `https://www.zillow.com/homedetails/x-Lexington-KY/${withRent.zpid}_zpid/` });
    const modal = readPage();
    expect(modal.current?.zpid).toBe(withRent.zpid);
    expect(modal.current?.lat).toBe(withRent.lat);
    expect(modal.current?.rentZestimate).toBe(withRent.rentZestimate);
    expect(modal.current?.listPrice).toBe(withRent.listPrice);
  });
});

describe("search responses the page already received (map pan / zoom)", () => {
  const realList = () => {
    const html = readFileSync(fx("lexington-search.html"), "utf8");
    const data = JSON.parse(html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s)![1]);
    return data.props.pageProps.searchPageState.cat1.searchResults.listResults as Record<string, unknown>[];
  };
  const mapItem = (i: number, extra: Record<string, unknown> = {}) => ({
    zpid: String(900000 + i),
    price: "$250K",
    latLong: { latitude: 38.0 + i * 0.0001, longitude: -84.5 },
    detailUrl: `/homedetails/${900000 + i}_zpid/`,
    statusType: "FOR_SALE",
    hdpData: { homeInfo: { zpid: 900000 + i, homeType: i % 2 ? "LOT" : "SINGLE_FAMILY", homeStatus: "FOR_SALE" } },
    ...extra,
  });

  async function adapterOn(file = "lexington-search.html") {
    const dom = new JSDOM(readFileSync(fx(file), "utf8"), { url: "https://www.zillow.com/lexington-ky/" });
    Object.assign(globalThis, { document: dom.window.document, location: dom.window.location });
    vi.resetModules();
    return { mod: await import("../../src/content/adapter"), dom };
  }

  it("reads every listing from real-shaped list results", async () => {
    const { mod } = await adapterOn();
    const found = mod.parseSearchResponse(JSON.stringify({ cat1: { searchResults: { listResults: realList() } } }));
    expect(found).toHaveLength(41);
    expect(found.every((l) => l.zpid && l.listPrice && l.lat != null)).toBe(true);
  });

  it("reads hundreds of map results (K/M prices, relative URLs, home types) and de-duplicates against list results", async () => {
    const { mod } = await adapterOn();
    const map = Array.from({ length: 480 }, (_, i) => mapItem(i));
    const body = JSON.stringify({ cat1: { searchResults: { mapResults: map, listResults: [mapItem(3), mapItem(4)] } } });
    const found = mod.parseSearchResponse(body);
    expect(found).toHaveLength(480);
    const byZpid = (z: string) => found.find((l) => l.zpid === z)!;
    expect(byZpid("900000").listPrice).toBe(250_000);
    expect(byZpid("900000").url).toBe("https://www.zillow.com/homedetails/900000_zpid/");
    expect(byZpid("900001").homeType).toBe("LOT");
    expect(mod.parseSearchResponse(JSON.stringify({ cat1: { searchResults: { mapResults: [mapItem(1, { price: "$1.2M" })] } } }))[0].listPrice).toBe(1_200_000);
  });

  it("returns nothing for a bot-check page, an error or garbage", async () => {
    const { mod } = await adapterOn();
    expect(mod.parseSearchResponse("<html><title>Access to this page has been denied</title></html>")).toEqual([]);
    expect(mod.parseSearchResponse('{"error":"nope"}')).toEqual([]);
    expect(mod.parseSearchResponse("{not json")).toEqual([]);
    expect(mod.parseSearchResponse("")).toEqual([]);
  });

  it("adds captured listings to the current results, and drops them when the search changes", async () => {
    const { mod, dom } = await adapterOn();
    const before = mod.readPage();
    const n = mod.ingestSearchResponse(
      JSON.stringify({ cat1: { searchResults: { mapResults: Array.from({ length: 120 }, (_, i) => mapItem(i)) } } }),
      Date.now() - 60_000,
    );
    expect(n).toBe(120);
    const after = mod.readPage();
    expect(after.results.length).toBe(before.results.length + 120);
    expect(after.source?.xhr).toBe(120);
    // A new search (SPA URL change) long after that response: the old map's listings are not carried over
    // (a response from the last 4 seconds is, because it can land just before the URL change that belongs to it).
    dom.window.history.pushState({}, "", "/lexington-ky/?searchQueryState=pan2");
    mod.ingestSearchResponse(JSON.stringify({ cat1: { searchResults: { mapResults: [mapItem(500)] } } }), Date.now() - 60_000);
    const panned = mod.readPage();
    expect(panned.results.some((l) => l.zpid === "900001")).toBe(false);
  });
});


describe("parseHoaMonthly", () => {
  it("prefers monthlyHoaFee, then hoaFee/associationFee with frequency normalized to monthly", async () => {
    vi.resetModules();
    const { parseHoaMonthly, fromZillowObj, hoaFromDom } = await import("../../src/content/adapter");
    expect(parseHoaMonthly({ monthlyHoaFee: 817 })).toBe(817);
    expect(parseHoaMonthly({ resoFacts: { hoaFee: 817, hoaFeeFrequency: "Monthly" } })).toBe(817);
    expect(parseHoaMonthly({ associationFee: 2400, associationFeeFrequency: "Annually" })).toBe(200);
    expect(parseHoaMonthly({ hoaFee: 600, hoaFeeFrequency: "Quarterly" })).toBe(200);
    expect(parseHoaMonthly({ hoaFee: "$1,200/year" })).toBe(100);
    expect(parseHoaMonthly({ monthlyHoaFee: null, hoaFee: 0 })).toBeUndefined();
    const l = fromZillowObj({ zpid: 1, price: 765000, monthlyHoaFee: 817, latitude: 37.7, longitude: -122.4 })!;
    expect(l.hoaMonthly).toBe(817);
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM(`<div id="root">HOA fee $817/mo</div>`, { url: "https://www.zillow.com/homedetails/x/1_zpid/" });
    expect(hoaFromDom(dom.window.document.getElementById("root")!)).toBe(817);
  });
});
