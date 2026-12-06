import { describe, expect, it } from "vitest";
import { COUNTY_BOXES, COUNTY_OUTLINE_BOXES, countyAt } from "../../src/lib/counties";
import { countyHint } from "../../src/lib/geo";

describe("county polygons", () => {
  it("classifies real listing coordinates from Zillow fixtures", () => {
    expect(countyAt(37.98687, -84.52428)).toBe("fayette"); // 107 Loch Lomond Dr, Lexington
    expect(countyAt(38.0313, -84.4846)).toBe("fayette"); // downtown Lexington
    expect(countyAt(37.74029, -84.21755)).toBe("madison"); // 115 Canterbury Rd, Richmond
    expect(countyAt(37.5742, -84.2961)).toBe("madison"); // Berea
    expect(countyHint(37.74029, -84.21755)).toBe("madison");
  });

  it("covers the southern tip of Fayette that the old box (min lat 37.96) missed", () => {
    expect(countyAt(37.8655, -84.3895)).toBe("fayette"); // south-east tip, below lat 37.96
    expect(countyAt(38.2015, -84.3792)).toBe("fayette"); // northern tip, above the old max lat 38.17
  });

  it("returns nothing for neighbouring counties and other places", () => {
    expect(countyAt(37.8883, -84.5897)).toBeUndefined(); // Nicholasville (Jessamine)
    expect(countyAt(38.2009, -84.8733)).toBeUndefined(); // Frankfort (Franklin)
    expect(countyAt(38.2, -84.25)).toBeUndefined(); // Bourbon/Clark side, north of Madison
    expect(countyAt(36.17, -86.78)).toBeUndefined(); // Nashville
    expect(countyAt(Number.NaN, -84)).toBeUndefined();
  });

  it("keeps the pre-filter boxes wide enough to contain each county outline", () => {
    for (const id of ["fayette", "madison"] as const) {
      const box = COUNTY_BOXES[id];
      const o = COUNTY_OUTLINE_BOXES[id];
      expect(box.minLat).toBeLessThanOrEqual(o.minLat);
      expect(box.maxLat).toBeGreaterThanOrEqual(o.maxLat);
      expect(box.minLon).toBeLessThanOrEqual(o.minLon);
      expect(box.maxLon).toBeGreaterThanOrEqual(o.maxLon);
    }
    // the box range asked for: lat 37.85–38.21, lon -84.66 to -84.28
    expect(COUNTY_BOXES.fayette.minLat).toBeLessThanOrEqual(37.85);
    expect(COUNTY_BOXES.fayette.maxLat).toBeGreaterThanOrEqual(38.21);
    expect(COUNTY_BOXES.fayette.minLon).toBeLessThanOrEqual(-84.66);
    expect(COUNTY_BOXES.fayette.maxLon).toBeGreaterThanOrEqual(-84.28);
  });
});
