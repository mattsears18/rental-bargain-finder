
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { findCardAnchor, isDetailPage } from "../../src/content/card";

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
