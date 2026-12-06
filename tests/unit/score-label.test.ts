import { describe, expect, it } from "vitest";
import { compareScores, displayBadge, isProvisional, shortScoreLabel } from "../../src/lib/score-label";
import { DEFAULT_FILTERS, rankSaved, type SavedListing } from "../../src/lib/store";

const NOW = Date.UTC(2026, 11, 6, 12);
function rec(key: string, over: Partial<SavedListing> = {}): SavedListing {
  return {
    key, county: "fayette", type: "house", price: 300_000, expected: 330_000, gap: 0.09, score: 60,
    confidence: "medium", reason: "r", url: "https://www.zillow.com/", stage: "quick", final: true,
    firstSeen: NOW, lastSeen: NOW, ...over,
  };
}

describe("provisional score labels", () => {
  it("writes a hollow-style label only when final is explicitly false", () => {
    expect(isProvisional({ final: false })).toBe(true);
    expect(isProvisional({ final: true })).toBe(false);
    expect(isProvisional({})).toBe(false);
    expect(isProvisional(undefined)).toBe(false);
    expect(shortScoreLabel(100, false)).toBe("~100");
    expect(shortScoreLabel(70, true)).toBe("70");
    expect(displayBadge({ badge: "100 · 26% under comps", score: 100, final: false })).toBe("~100 Quick");
    expect(displayBadge({ badge: "~48 · 1% over zestimate", score: 48, final: false })).toBe("~48 Quick");
    expect(displayBadge({ badge: "70 · 5% under comps", score: 70, final: true })).toBe("70 · 5% under comps");
    expect(displayBadge({ badge: "70 · 5% under comps", score: 70 })).toBe("70 · 5% under comps");
  });

  it("ranks a finished 70 above a quick 100, then by score among the same kind", () => {
    const rows = [
      rec("quick100", { score: 100, final: false, stage: "quick" }),
      rec("final70", { score: 70, final: true, stage: "full" }),
      rec("final90", { score: 90, final: true, stage: "full" }),
      rec("quick80", { score: 80, final: false, stage: "land", gap: 0.4 }),
      rec("quick80b", { score: 80, final: false, stage: "quick", gap: 0.1 }),
    ];
    expect(rankSaved(rows, DEFAULT_FILTERS, NOW).rows.map((r) => r.key)).toEqual(["final90", "final70", "quick100", "quick80", "quick80b"]);
    expect(compareScores(rows[0], rows[1])).toBeGreaterThan(0); // quick 100 sorts after final 70
  });
});
