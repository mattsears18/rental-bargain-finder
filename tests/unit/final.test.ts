import { describe, expect, it } from "vitest";
import { FINAL_MAX_AGE_MS, canReuse, domBucket, inputSig, type FinalRecord } from "../../src/lib/final";
import type { BargainScore, Listing } from "../../src/lib/types";

const NOW = Date.UTC(2026, 11, 6, 12);
const base: Listing = { key: "zpid:1", listPrice: 250_000, status: "FOR_SALE", daysOnMarket: 3, zestimate: 260_000 };
const final: FinalRecord = {
  sig: inputSig(base),
  at: NOW - 86_400_000,
  rich: 0,
  slope: true,
  score: { score: 61 } as BargainScore,
  compsCount: 0,
};

describe("when a finished score is reused", () => {
  it("reuses it for the same price, status and days-on-market bucket", () => {
    expect(canReuse(final, { ...base }, NOW)).toBe(true);
    expect(canReuse(final, { ...base, daysOnMarket: 9 }, NOW)).toBe(true); // same bucket
    expect(canReuse(final, { ...base, zestimate: 999_999 }, NOW)).toBe(true); // Zestimate drift alone does not re-score
  });

  it("re-scores when the price, status or days-on-market bucket changes", () => {
    expect(canReuse(final, { ...base, listPrice: 239_000 }, NOW)).toBe(false);
    expect(canReuse(final, { ...base, status: "PENDING" }, NOW)).toBe(false);
    expect(canReuse(final, { ...base, daysOnMarket: 20 }, NOW)).toBe(false);
  });

  it("re-scores once the stored result is a week old", () => {
    expect(canReuse({ ...final, at: NOW - FINAL_MAX_AGE_MS + 1000 }, base, NOW)).toBe(true);
    expect(canReuse({ ...final, at: NOW - FINAL_MAX_AGE_MS }, base, NOW)).toBe(false);
    expect(canReuse(undefined, base, NOW)).toBe(false);
  });

  it("re-scores once when a detail page adds a description, but a search card never invalidates a detail score", () => {
    expect(canReuse(final, { ...base, description: "Motivated seller" }, NOW)).toBe(false);
    expect(canReuse({ ...final, rich: 1 }, base, NOW)).toBe(true);
  });

  it("buckets days on market at the score's 1.5× and 2× thresholds (53 and 71 days)", () => {
    expect([0, 13, 14, 29, 30, 52, 53, 70, 71, 400].map(domBucket)).toEqual(["0", "0", "1", "1", "2", "2", "3", "3", "4", "4"]);
    expect(domBucket(undefined)).toBe("?");
  });
});
