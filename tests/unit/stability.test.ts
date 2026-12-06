import { readFileSync } from "fs";
import { join } from "path";
import { JSDOM } from "jsdom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getComps } from "../../src/lib/comps";
import { setFayetteBundle } from "../../src/lib/comps/fayette-pva";
import { scoreListing } from "../../src/lib/score";
import { buildScoreInput } from "../../src/lib/score-input";
import type { LandCheck, Listing } from "../../src/lib/types";

const html = readFileSync(join(__dirname, "../../fixtures/live/lexington-search.html"), "utf8");
const URL_ = "https://www.zillow.com/lexington-ky/";

type Obj = Record<string, any>;

/** Load the real Lexington page after editing which listings are in the page data and on screen. */
async function readWith(edit: (results: Obj[]) => Obj[]): Promise<Listing[]> {
  const dom = new JSDOM(html, { url: URL_ });
  const doc = dom.window.document;
  const script = doc.getElementById("__NEXT_DATA__")!;
  const data = JSON.parse(script.textContent!);
  const sr = data.props.pageProps.searchPageState.cat1.searchResults;
  sr.listResults = edit(sr.listResults);
  script.textContent = JSON.stringify(data);
  const keep = new Set(sr.listResults.map((r: Obj) => String(r.zpid)));
  for (const a of [...doc.querySelectorAll("article[id^='zpid_']")]) if (!keep.has(a.id.replace("zpid_", ""))) a.remove();
  Object.assign(globalThis, { document: doc, location: dom.window.location });
  vi.resetModules();
  return (await import("../../src/content/adapter")).readPage().results;
}

const land: LandCheck = {
  flood: { zone: "X", floodway: false, sfha: false },
  soil: { septic: "somewhat limited", name: "Maury silt loam" },
  slopePct: 3.2,
  epaSites: [],
  roadFrontage: true,
  acsMedian: 285_000,
  fhfaFactor: 1.08,
  errors: [],
};

async function scoreOf(l: Listing) {
  const { comps } = await getComps({ lat: l.lat!, lon: l.lon!, propertyClass: l.propertyClass });
  const input = buildScoreInput(l, land, comps)!;
  const score = scoreListing(input);
  if ("error" in score) throw new Error(score.error);
  return { input, score };
}

describe("a property's score does not depend on what else is in view", () => {
  beforeEach(() => {
    setFayetteBundle({
      generatedAt: "2026-12-05",
      sales: Array.from({ length: 12 }, (_, i) => ({
        id: `s${i}`,
        price: 240_000 + i * 9_000,
        date: "2026-08-01",
        lat: 37.98687 + (i - 6) * 0.0009,
        lon: -84.52428 + (i % 3) * 0.0008,
        acres: 0.3,
        sqft: 2500 + i * 40,
        propertyClass: "R",
        reportType: "residential",
        saleType: "arms-length",
      })) as any,
    });
  });

  it("gives the same listing the same inputs and the same score with different sibling sets, on-screen cards and neighbour days-on-market", async () => {
    const full = await readWith((r) => r);
    const target = full.find((l) => l.zpid === "77552046")!; // 107 Loch Lomond Dr
    expect(target).toBeTruthy();

    const variants: Record<string, (r: Obj[]) => Obj[]> = {
      "five other listings": (r) => [r.find((x) => String(x.zpid) === "77552046")!, ...r.filter((x) => String(x.zpid) !== "77552046").slice(0, 4)],
      "alone": (r) => r.filter((x) => String(x.zpid) === "77552046"),
      "reversed with the stalest neighbours": (r) =>
        [...r].reverse().map((x) =>
          String(x.zpid) === "77552046" ? x : { ...x, hdpData: { homeInfo: { ...x.hdpData.homeInfo, daysOnZillow: 900 } } },
        ),
      "neighbours with a 2-day median (the old viewport-median would have triggered the stale-listing bonus)": (r) =>
        r.map((x) => (String(x.zpid) === "77552046" ? x : { ...x, hdpData: { homeInfo: { ...x.hdpData.homeInfo, daysOnZillow: 2 } } })),
    };

    const base = await scoreOf(target);
    expect(base.score.score).toBeGreaterThanOrEqual(0);
    // Sensitivity check: had the area median come from the neighbours (here 2 days), this listing's score would have moved.
    const moved = scoreListing({ ...base.input, areaMedianDom: 2 });
    expect("error" in moved ? -1 : moved.score).not.toBe(base.score.score);
    for (const [name, edit] of Object.entries(variants)) {
      const got = (await readWith(edit)).find((l) => l.zpid === "77552046");
      expect(got, name).toBeTruthy();
      const again = await scoreOf(got!);
      expect(again.input, `${name}: score inputs`).toEqual(base.input);
      expect(again.score, `${name}: score`).toEqual(base.score);
    }
  });

  it("does not take comps from sold listings on the page", async () => {
    // getComps accepts only the property's location, so there is no way to feed it the viewport.
    const a = await getComps({ lat: 37.74029, lon: -84.21755 }); // Richmond: no official sales feed
    expect(a).toEqual({ comps: [], primary: "none" });
    const fayette = await getComps({ lat: 37.98687, lon: -84.52428 });
    expect(fayette.primary).toBe("fayette-pva");
    expect(fayette.comps.every((c) => c.source === "fayette-pva")).toBe(true);
  });
});
