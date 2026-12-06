import { describe, expect, it } from "vitest";
import { getFayetteComps, setFayetteBundle } from "../../src/lib/comps/fayette-pva";
import { getComps } from "../../src/lib/comps";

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
    // Madison has no official sales feed and on-page solds are never used: no comps at all.
    const routed = await getComps({ lat: 37.7479, lon: -84.2947 });
    expect(routed).toEqual({ comps: [], primary: "none" });
    const fayette = await getComps({ lat: 38.0313, lon: -84.4846 });
    expect(fayette.primary).toBe("fayette-pva");
    setFayetteBundle(undefined);
  });
});
