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
