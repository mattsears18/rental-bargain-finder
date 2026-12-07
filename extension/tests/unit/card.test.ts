
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { findCardAnchor, isDetailPage, renderInner } from "../../src/content/card";
import { analyzeProperty } from "../../src/lib/property";

describe("detail card placement", () => {
  it("recognizes Zillow home details URLs and ignores searches", () => {
    expect(isDetailPage("https://www.zillow.com/homedetails/2833-Clays-Mill-Rd-Lexington-KY-40503/77557354_zpid/")).toBe(true);
    expect(isDetailPage("https://www.zillow.com/lexington-ky/")).toBe(false);
    expect(isDetailPage("https://example.com/homedetails/x")).toBe(false);
  });

  it("anchors just after the price block, and floats if the price block is missing", () => {
    const priced = new JSDOM(`<div class="wrap"><div data-testid="home-details-chip-container">For sale</div><div data-testid="price">$300,000</div><div data-testid="bed-bath-sqft-facts">3 bd</div></div>`).window.document;
    const a = findCardAnchor(priced);
    expect(a.floating).toBe(false);
    expect((a.parent as HTMLElement).querySelector("[data-testid='price']")).toBeTruthy();
    expect(a.before).toBe(priced.querySelector("[data-testid='price']")!.nextSibling);

    const bare = new JSDOM(`<div id="app">no price here</div>`).window;
    // findCardAnchor uses document.body for fallback; pass a document with body
    const b = findCardAnchor(bare.document);
    expect(b.floating).toBe(true);
    expect(b.parent).toBe(bare.document.body);
  });
});

describe("card content", () => {
  const base = { key: "zpid:1", listPrice: 200_000, address: "1 Main St" };
  const view = (listing: object, land?: object, landDone = true) =>
    analyzeProperty({ listing: { ...base, ...listing }, land: land as never, landState: landDone ? "done" : "pending", slopeState: landDone ? "done" : "pending", updatedAt: 0 }, undefined);

  it("leads with the rent ratio and 1% tag, then rent, cash flow, other returns, then the flood zone", () => {
    const html = renderInner(view({ rentZestimate: 2100 }, { errors: [], epaSites: [], flood: { zone: "X", floodway: false, sfha: false } }));
    const order = ["1.05%", "1% pass", "Est. rent", "Cash flow", "Cash-on-cash", "Cap rate", "Max offer for 1%", "Flood: Zone X, minimal"].map((s) => html.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Zillow Rent Zestimate");
    expect(html).toContain("$210,000".replace("210", "210")); // max offer for 1% = rent / 0.01
  });

  it("adds one hold-period IRR line with the conservative-optimistic range, after the return metrics and before flood", () => {
    const html = renderInner(view({ rentZestimate: 2100, zip: "40475" }, { errors: [], epaSites: [], flood: { zone: "X", floodway: false, sfha: false } }));
    expect(html).toMatch(/5-yr IRR <b>-?\d+%<\/b> <span class="muted">\(-?\d+%–-?\d+%\)/);
    const order = ["Max offer for 1%", "5-yr IRR", "Flood: Zone X"].map((s) => html.indexOf(s));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(order.every((i) => i >= 0)).toBe(true);
  });

  it("shows a high-risk flood zone in red and never shows soil, septic or slope", () => {
    const html = renderInner(
      view({ rentZestimate: 1500 }, { errors: [], epaSites: [], slopePct: 22, flood: { zone: "AE", floodway: false, sfha: true }, soil: { septic: "very limited" } }),
    );
    expect(html).toContain('class="flood bad"');
    expect(html).toContain("Flood: Zone AE, high risk");
    expect(html).not.toMatch(/septic|soil|slope/i);
  });

  it("shows HOA when known, HOA unknown on a condo without dues, a rent warning for an outlandish Zestimate, and cash-flow details collapsed", () => {
    const withHoa = renderInner(view({ rentZestimate: 2100, hoaMonthly: 817, homeType: "CONDO" }, { errors: [], epaSites: [], flood: { zone: "X", floodway: false, sfha: false } }));
    expect(withHoa).toContain("HOA");
    expect(withHoa).toContain("$817");
    expect(withHoa).toContain("Cash flow details");
    expect(withHoa).not.toMatch(/<details class="cf-details" open/);
    const unknown = renderInner(view({ rentZestimate: 2100, homeType: "CONDO" }, { errors: [], epaSites: [], flood: { zone: "X", floodway: false, sfha: false } }));
    expect(unknown).toContain("HOA unknown");
    const warned = renderInner(view({ rentZestimate: 9138, listPrice: 765_000, livingAreaSqft: 1419, state: "CA", zip: "94103" }, { errors: [], epaSites: [], flood: { zone: "X", floodway: false, sfha: false } }));
    expect(warned).toMatch(/Rent looks unusual/);
    const gone = renderInner(view({ rentZestimate: 1500 }, { errors: ["flood: timed out"], epaSites: [], unavailable: ["flood zone"] }));
    expect(gone).toContain("Flood: unavailable");
  });

  it("says so when there is no rent, still shows flood, and never throws on a half-read listing", () => {
    const html = renderInner(view({}, { errors: [], epaSites: [], flood: { zone: "X", floodway: false, sfha: false } }));
    expect(html).toMatch(/No rent estimate/);
    expect(html).toContain("Flood: Zone X");
    expect(renderInner(undefined)).toMatch(/Reading/);
    expect(renderInner(view({ rentZestimate: 1500 }, undefined, false))).toContain("Flood: checking");
  });
});
