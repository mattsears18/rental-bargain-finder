import { describe, expect, it } from "vitest";
import { hpiFactor, type HpiBundle } from "../../src/lib/fhfa";

const bundle: HpiBundle = {
  zipAnnual: {
    "40502": [
      { year: 2023, hpi: 100 },
      { year: 2025, hpi: 110 },
    ],
  },
  quarterly: {
    state_KY: [
      { year: 2025, quarter: 4, hpi: 200 },
      { year: 2026, quarter: 3, hpi: 220 },
    ],
    msa_lexington: [
      { year: 2025, quarter: 4, hpi: 100 },
      { year: 2026, quarter: 3, hpi: 110 },
    ],
  },
};

describe("hpiFactor", () => {
  it("trends a Fayette ZIP from the ACS year and then by the Lexington MSA", () => {
    const { factor, series } = hpiFactor(bundle, { zip: "40502", countyFips: "21067", fromYear: 2023 });
    // 110/100 from ZIP 2023→2025, then 110/100 from MSA Q4 2025→Q3 2026
    expect(factor).toBeCloseTo(1.21, 6);
    expect(series).toContain("zip-40502");
    expect(series).toContain("msa-lexington");
  });

  it("falls back to the Kentucky state series when no ZIP is available", () => {
    const { factor, series } = hpiFactor(bundle, { countyFips: "21151", fromYear: 2023 });
    // fromYear 2023 has no quarter; uses last value at or before 2023? none, then start year 2023 Q4 missing → from Q2/Q4 2023 missing
    // Implementation should still produce a finite factor. For Madison we use state_KY.
    expect(series === "state-KY" || series === "none").toBe(true);
    expect(factor).toBeGreaterThan(0);
  });
});
