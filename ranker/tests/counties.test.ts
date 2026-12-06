import { describe, expect, it } from "vitest";
import { classifyCounty, distanceToBoundaryMi, loadCounties } from "../src/counties";

describe("classifyCounty (Census TIGER polygons)", () => {
  it.each([
    ["downtown Lexington", 38.0406, -84.5037, "fayette"],
    ["Fayette east side", 38.03, -84.3, "fayette"],
    ["Fayette south of the engine's coarse box (lat 37.96)", 37.9, -84.4, "fayette"],
    ["Richmond", 37.7479, -84.2947, "madison"],
    ["Berea", 37.5687, -84.2963, "madison"],
    ["Madison north", 37.88, -84.35, "madison"],
  ])("%s", (_n, lat, lon, county) => {
    expect(classifyCounty({ latitude: lat, longitude: lon })).toMatchObject({ county, how: "polygon" });
  });

  it.each([
    ["Nicholasville (Jessamine)", 37.8806, -84.573],
    ["Georgetown (Scott)", 38.2098, -84.5588],
    ["Winchester (Clark)", 37.99, -84.18],
    ["Paris (Bourbon)", 38.2098, -84.2533],
  ])("rejects %s", (_n, lat, lon) => {
    expect(classifyCounty({ latitude: lat, longitude: lon }).county).toBeUndefined();
  });

  it("trusts location over the record's county text", () => {
    // Record claims Madison (151) but the point is in Lexington.
    expect(classifyCounty({ latitude: 38.0406, longitude: -84.5037, stateFips: "21", countyFips: "151" }).county).toBe("fayette");
    // Record claims Fayette but the point is in Nicholasville: rejected.
    expect(classifyCounty({ latitude: 37.8806, longitude: -84.573, stateFips: "21", countyFips: "067" }).county).toBeUndefined();
  });

  it("rescues a point a hair outside the outline when the record's FIPS agrees", () => {
    const fayette = loadCounties().find((c) => c.id === "fayette")!;
    // Walk west from downtown until we leave the polygon, then step to just outside it.
    let lon = -84.5037;
    while (classifyCounty({ latitude: 38.0406, longitude: lon }).county === "fayette") lon -= 0.001;
    const justOutside = { latitude: 38.0406, longitude: lon };
    expect(distanceToBoundaryMi(justOutside.latitude, justOutside.longitude, fayette)).toBeLessThan(0.1);
    expect(classifyCounty({ ...justOutside, stateFips: "21", countyFips: "067" })).toMatchObject({ county: "fayette", how: "fips-near-boundary" });
    expect(classifyCounty({ ...justOutside, stateFips: "21", countyFips: "113" }).county).toBeUndefined();
  });

  it("uses the record's FIPS only when there are no coordinates", () => {
    expect(classifyCounty({ stateFips: "21", countyFips: "151" })).toMatchObject({ county: "madison", how: "fips-no-coords" });
    expect(classifyCounty({ stateFips: "21", countyFips: "113" }).county).toBeUndefined();
  });
});
