import { describe, it, expect } from "vitest";
import { getLandCheck } from "../../src/lib/land";
import { getSlope } from "../../src/lib/land/usgs";
import { getFrontage } from "../../src/lib/land/frontage";
import { getParcel } from "../../src/lib/land/parcels";

// Real public APIs, real coordinates from the live Zillow captures. Run: npm run test:live-apis
const LEX = { lat: 38.011593, lon: -84.53968 }; // 2833 Clays Mill Rd, Lexington (Fayette)
const RICH = { lat: 37.709686, lon: -84.45052 }; // 289 Turner Rdg, Richmond (Madison)

describe("live land APIs", () => {
  it("slope works in Lexington (3DEP or Open-Meteo, never an abort error)", async () => {
    const s = await getSlope(LEX.lat, LEX.lon);
    expect(s).toBeDefined();
    expect(s!.pct).toBeGreaterThanOrEqual(0);
    expect(s!.pct).toBeLessThan(60);
    console.log("slope Lexington", s);
  });

  it("road frontage from TIGERweb with the parcel polygon", async () => {
    const parcel = await getParcel(LEX.lat, LEX.lon);
    expect(parcel?.geometry).toBeDefined();
    const f = await getFrontage(LEX.lat, LEX.lon, parcel);
    expect(f).toBeDefined();
    expect(f!.basis).toBe("parcel");
    expect(f!.hasRoad).toBe(true);
    console.log("frontage", f);
  });

  it("full land check for Lexington has flood, soils, slope, parcel and frontage", async () => {
    const land = await getLandCheck(LEX.lat, LEX.lon);
    console.log(JSON.stringify({ ...land, parcel: land.parcel && { ...land.parcel, geometry: undefined } }, null, 1));
    expect(land.flood).toBeDefined();
    expect(land.soil).toBeDefined();
    expect(land.slopePct).toBeDefined();
    expect(land.parcel?.id).toBeTruthy();
    expect(land.roadFrontage).toBe(true);
  });

  it("full land check for Richmond (Madison County)", async () => {
    const land = await getLandCheck(RICH.lat, RICH.lon);
    console.log(JSON.stringify({ ...land, parcel: land.parcel && { ...land.parcel, geometry: undefined } }, null, 1));
    expect(land.slopePct).toBeDefined();
    expect(land.flood ?? land.soil).toBeDefined();
  });
});
