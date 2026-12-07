
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { JSDOM } from "jsdom";
import { beginMatchView, paginationElements, paintScanResults, showZillowResults, zillowCardLists } from "../../src/content/results";
import { emptyScan, type ScanState } from "../../src/lib/scan";

function mount() {
  const dom = new JSDOM(
    `<!doctype html><html><body>
      <div id="grid-search-results">
        <div class="search-page-list-header">
          <button data-testid="sort-popover-dropdown-button" class="a11y-pagination-focus">Sort</button>
        </div>
        <ul class="photo-cards">
          <li><article data-testid="property-card" id="zpid_1">Zillow card</article></li>
        </ul>
        <nav class="search-pagination" data-testid="search-pagination" aria-label="Pagination">
          <a href="/lexington-ky/2_p/">2</a>
          <button type="button" aria-label="Next page">Next</button>
        </nav>
      </div>
    </body></html>`,
    { url: "https://www.zillow.com/lexington-ky/" },
  );
  Object.assign(globalThis, { document: dom.window.document, location: dom.window.location, window: dom.window, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element });
  return dom;
}

const done = (over: Partial<ScanState> = {}): ScanState => ({
  ...emptyScan(0.01),
  status: "done",
  matched: 2,
  scanned: 80,
  totalPages: 17,
  page: 17,
  rows: [
    { key: "zpid:a", url: "https://www.zillow.com/homedetails/a/1_zpid/", address: "1 High Ratio St, Richmond, KY", price: 100000, rent: 1500, ratio: 0.015, ratioPct: "1.50%", cashFlow: 200, beds: 3, baths: 2, sqft: 1400, photoUrl: "https://photos.zillowstatic.com/fp/aaa-p_e.jpg", onePct: "pass" },
    { key: "zpid:b", url: "https://www.zillow.com/homedetails/b/2_zpid/", address: "2 Next St, Richmond, KY", price: 200000, rent: 2000, ratio: 0.01, ratioPct: "1.00%", cashFlow: -50, beds: 2, baths: 1, photoUrl: "https://photos.zillowstatic.com/fp/bbb-p_e.jpg", onePct: "pass" },
  ],
  ...over,
});

describe("on-page scan results", () => {
  let dom: JSDOM;
  beforeEach(() => {
    dom = mount();
  });
  afterEach(() => dom.window.close());

  it("finds pagination and the photo-card list, and does not treat the sort button as pagination", () => {
    expect(zillowCardLists()).toHaveLength(1);
    const pages = paginationElements();
    expect(pages.some((el) => el.matches("[data-testid='search-pagination']"))).toBe(true);
    expect(pages.some((el) => el.matches("[data-testid='sort-popover-dropdown-button']") || el.closest(".search-page-list-header"))).toBe(false);
  });

  it("replaces Zillow's cards with sorted match cards and hides pagination, then Show Zillow results restores them", () => {
    beginMatchView();
    paintScanResults(done());
    const list = zillowCardLists()[0];
    const nav = document.querySelector("[data-testid='search-pagination']") as HTMLElement;
    expect(list.getAttribute("data-bf-scan-hide")).toBe("1");
    expect(nav.getAttribute("data-bf-scan-hide")).toBe("1");
    const root = document.getElementById("bf-scan-results")!;
    expect(root.hidden).toBe(false);
    const head = root.querySelector("#bf-scan-head") as HTMLElement;
    expect(head.dataset.status).toBe("done");
    expect(head.textContent).toContain("Done: 2 matches across all 17 pages");
    expect(head.querySelector(".bf-scan-check")).toBeTruthy();
    expect(head.querySelector(".bf-scan-spinner")).toBeFalsy();
    expect(root.querySelector(".bf-scan-skel")).toBeFalsy();
    expect(head.textContent).toMatch(/Rescan/);
    expect(head.textContent).toMatch(/Show Zillow results/);
    const cards = [...root.querySelectorAll<HTMLAnchorElement>("a.bf-scan-card")];
    expect(cards.map((c) => c.dataset.key)).toEqual(["zpid:a", "zpid:b"]);
    expect(cards[0].href).toContain("/homedetails/a/");
    expect(cards[0].innerHTML).toContain("1 High Ratio St");
    expect(cards[0].querySelector("img")!.src).toContain("aaa-p_e.jpg");
    expect(cards[0].textContent).toContain("1.50%");
    expect(cards[0].textContent).toContain("+$200/mo cash flow");
    expect(cards[1].textContent).toContain("−$50/mo cash flow");

    // a new match is inserted in ratio order without dropping the existing card nodes
    const first = cards[0];
    paintScanResults(
      done({
        matched: 3,
        rows: [
          { key: "zpid:c", url: "https://www.zillow.com/homedetails/c/3_zpid/", address: "3 Best St", price: 80000, rent: 1600, ratio: 0.02, ratioPct: "2.00%", cashFlow: 400, onePct: "pass" },
          ...done().rows,
        ],
      }),
    );
    const again = [...root.querySelectorAll<HTMLAnchorElement>("a.bf-scan-card")];
    expect(again.map((c) => c.dataset.key)).toEqual(["zpid:c", "zpid:a", "zpid:b"]);
    expect(again[1]).toBe(first); // existing node reused (live update, no full rebuild)

    showZillowResults();
    paintScanResults(done());
    expect(document.getElementById("bf-scan-results")!.hidden).toBe(true);
    expect(list.hasAttribute("data-bf-scan-hide")).toBe(false);
    expect(nav.hasAttribute("data-bf-scan-hide")).toBe(false);
  });

  it("re-hides pagination and the card list if Zillow re-inserts them", () => {
    beginMatchView();
    paintScanResults(done());
    const host = document.getElementById("grid-search-results")!;
    const ul = document.createElement("ul");
    ul.className = "photo-cards";
    ul.innerHTML = "<li>new page of cards</li>";
    host.appendChild(ul);
    const nav = document.createElement("nav");
    nav.className = "search-pagination";
    nav.setAttribute("data-testid", "search-pagination-2");
    nav.innerHTML = `<a href="/lexington-ky/3_p/">3</a>`;
    host.appendChild(nav);
    paintScanResults(done());
    expect(ul.getAttribute("data-bf-scan-hide")).toBe("1");
    expect(nav.getAttribute("data-bf-scan-hide")).toBe("1");
    expect(document.getElementById("bf-scan-results")!.parentElement).toBe(host);
  });

  it("shows a spinner, page progress, live counts, a skeleton card, and Stop while scanning", () => {
    beginMatchView();
    paintScanResults(done({ status: "running", page: 8, totalPages: 17, scanned: 328, matched: 9, rows: done().rows }));
    const head = document.getElementById("bf-scan-head")!;
    expect(head.dataset.status).toBe("running");
    expect(head.querySelector(".bf-scan-spinner")).toBeTruthy();
    expect(head.textContent).toContain("Scanning page 9 of 17");
    expect(head.textContent).toContain("328 scanned · 9 matches (min 1.00%)");
    expect(head.textContent).toMatch(/Stop/);
    const bar = head.querySelector("progress") as HTMLProgressElement;
    expect(bar.max).toBe(17);
    expect(bar.value).toBe(8);
    const grid = document.getElementById("bf-scan-grid")!;
    const kids = [...grid.children];
    expect(kids.at(-1)?.classList.contains("bf-scan-skel")).toBe(true);
    expect(kids.filter((el) => el.classList.contains("bf-scan-card")).map((el) => (el as HTMLElement).dataset.key)).toEqual(["zpid:a", "zpid:b"]);
  });

  it("styles captcha/blocked and stopped states distinctly from each other and from done", () => {
    beginMatchView();
    paintScanResults(done({ status: "blocked", page: 8, message: "Zillow showed a human-check (captcha) instead of results. Partial results kept; open Zillow, clear any check, then resume." }));
    const head = document.getElementById("bf-scan-head")!;
    expect(head.dataset.status).toBe("blocked");
    expect(head.textContent).toContain("Paused — Zillow asked for a human check");
    expect(head.textContent).toMatch(/human-check|captcha/i);
    expect(head.textContent).toMatch(/Resume/);
    expect(head.querySelector(".bf-scan-spinner")).toBeFalsy();
    expect(document.querySelector(".bf-scan-skel")).toBeFalsy();
    paintScanResults(done({ status: "stopped", page: 8, message: "Stopped. Partial results kept; press Resume to continue." }));
    expect(head.dataset.status).toBe("stopped");
    expect(head.textContent).toContain("Stopped at page 8 of 17");
    expect(head.dataset.status).not.toBe("blocked");
  });
});
