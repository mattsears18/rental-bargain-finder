import { describe, it, expect } from "vitest";
import { getLandCheck } from "../../src/lib/land";
import { getSlope } from "../../src/lib/land/usgs";

// Real public APIs, real coordinates from the live Zillow captures. Run: npm run test:live-apis
const LEX = { lat: 38.011593, lon: -84.53968 }; // 2833 Clays Mill Rd, Lexington (Fayette)
const RICH = { lat: 37.709686, lon: -84.45052 }; // 289 Turner Rdg, Richmond (Madison)

describe("live land APIs", () => {
  it("slope works in Lexington (3DEP or Open-Meteo, never an abort error)", async () => {
    const s = await getSlope(LEX.lat, LEX.lon);
    expect(s).toBeDefined();
    expect(s!.pct).toBeGreaterThanOrEqual(0);
    expect(s!.pct).toBeLessThan(60);
  });

  it("land check for Lexington has a FEMA flood zone and slope", async () => {
    const land = await getLandCheck(LEX.lat, LEX.lon);
    expect(land.flood?.zone).toBeTruthy();
    expect(land.slopePct).toBeDefined();
  });

  it("land check for Richmond (Madison County) has a FEMA flood zone", async () => {
    const land = await getLandCheck(RICH.lat, RICH.lon);
    expect(land.flood?.zone).toBeTruthy();
  });
});
