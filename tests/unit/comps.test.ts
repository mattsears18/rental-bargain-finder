import { describe, expect, it } from "vitest";
import { compsFromOnPage } from "../../src/lib/comps/zillow-on-page";
import { getFayetteComps, setFayetteBundle } from "../../src/lib/comps/fayette-pva";
import { getComps } from "../../src/lib/comps";

describe("on-page comps", () => {
  it("keeps solds within one mile and drops those farther away", () => {
    const comps = compsFromOnPage(
      [
        { price: 1, lat: 38.0313, lon: -84.4846 },
        { price: 2, lat: 38.2, lon: -84.7 },
      ],
      { lat: 38.0313, lon: -84.4846 },
    );
    expect(comps).toHaveLength(1);
    expect(comps[0].price).toBe(1);
  });
});

describe("Fayette PVA comps source", () => {
  it("returns official sales near a Fayette pin and ignores Madison pins at the router", async () => {
    setFayetteBundle({
      generatedAt: "2026-12-05",
      sales: [
        {
          id: "1",
          price: 500_000,
          date: "2026-06-01",
          lat: 38.0313,
          lon: -84.4846,
          reportType: "residential",
          propertyClass: "R",
        },
      ],
    });
    const near = await getFayetteComps({ lat: 38.0313, lon: -84.4846 });
    expect(near).toHaveLength(1);
    expect(near[0].source).toBe("fayette-pva");
    const routed = await getComps({
      lat: 37.7479,
      lon: -84.2947,
      soldOnPage: [{ price: 200_000, lat: 37.748, lon: -84.295 }],
    });
    expect(routed.primary).toBe("zillow-on-page");
    expect(routed.comps[0].price).toBe(200_000);
    const fayette = await getComps({ lat: 38.0313, lon: -84.4846 });
    expect(fayette.primary).toBe("fayette-pva");
    setFayetteBundle(undefined);
  });
});
