import { describe, expect, it } from "vitest";
import { progressFraction, progressMessage } from "../../src/panel/progress";

describe("side-panel progress copy", () => {
  it("shows Scoring N of M while some listings have no score yet", () => {
    expect(progressMessage({ stats: { total: 15, scored: 9, landDone: 2, slopeDone: 0 }, settled: 9 })).toBe(
      "Scoring 9 of 15…",
    );
  });

  it("counts no-data failures as settled so the indicator can move on to land checks", () => {
    expect(progressMessage({ stats: { total: 15, scored: 13, landDone: 15, slopeDone: 0 }, settled: 15 })).toBe(
      "Checking slope 0 of 15…",
    );
  });

  it("switches to land, then slope, then clears when everything finished or failed", () => {
    const stats = { total: 15, scored: 15, landDone: 10, slopeDone: 0 };
    expect(progressMessage({ stats, settled: 15 })).toBe("Checking land 10 of 15…");
    expect(progressMessage({ stats: { ...stats, landDone: 15, slopeDone: 12 }, settled: 15 })).toBe(
      "Checking slope 12 of 15…",
    );
    expect(progressMessage({ stats: { ...stats, landDone: 15, slopeDone: 15 }, settled: 15 })).toBe("");
  });

  it("uses a short detail-view message for a single listing", () => {
    expect(progressMessage({ current: { landState: "pending" } })).toBe("Scoring this listing…");
    expect(progressMessage({ current: { landState: "running", score: { score: 44 } } })).toBe(
      "Checking flood, soils and parcel…",
    );
    expect(progressMessage({ current: { landState: "done", score: { score: 44 }, slopeState: "pending" } })).toBe(
      "Checking slope…",
    );
    expect(progressMessage({ current: { landState: "done", scoreError: "No list price", slopeState: "done" } })).toBe("");
  });

  it("advances the bar as score, land, and slope each finish", () => {
    expect(progressFraction({ stats: { total: 10, scored: 5, landDone: 0, slopeDone: 0 }, settled: 5 })).toBeCloseTo(5 / 30);
    expect(progressFraction({ stats: { total: 10, scored: 10, landDone: 10, slopeDone: 0 }, settled: 10 })).toBeCloseTo(20 / 30);
    expect(progressFraction({ stats: { total: 10, scored: 10, landDone: 10, slopeDone: 10 }, settled: 10 })).toBe(1);
    expect(progressFraction({ current: { landState: "done", score: {}, slopeState: "pending" } })).toBeCloseTo(2 / 3);
  });
});
