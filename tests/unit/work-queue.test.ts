import { describe, expect, it } from "vitest";
import {
  formatViewStatus,
  planWork,
  recoverLandState,
  shouldRepublish,
  viewStats,
  workKind,
  type WorkAnalysis,
} from "../../src/lib/work-queue";
import type { SavedListing } from "../../src/lib/store";
import type { Listing } from "../../src/lib/types";

const rec = (key: string, over: Partial<SavedListing> = {}): SavedListing => ({
  key,
  county: "fayette",
  type: "house",
  price: 300_000,
  expected: 330_000,
  gap: 0.1,
  score: 80,
  confidence: "medium",
  reason: "r",
  url: "https://www.zillow.com/",
  lat: 38.03,
  lon: -84.5,
  stage: "quick",
  final: false,
  firstSeen: 1,
  lastSeen: 1,
  ...over,
});
const listing = (key: string): Listing => ({ key, lat: 38.03, lon: -84.5, listPrice: 300_000 });

describe("workKind and recoverLandState", () => {
  it("treats a leftover running check as pending after the worker is gone (SW restart)", () => {
    expect(recoverLandState("running", 0)).toBe("pending");
    expect(recoverLandState("running", 1)).toBe("running"); // still in flight in this SW lifetime
    expect(recoverLandState("pending", 0)).toBe("pending");
    expect(recoverLandState("done", 0)).toBe("done");
  });

  it("queues land for a quick/provisional saved record, slope once land finished, nothing when final", () => {
    expect(workKind({ final: false, stage: "quick" }, undefined)).toBe("land");
    expect(workKind({ final: false, stage: "land" }, undefined)).toBe("slope");
    expect(workKind({ final: true, stage: "full" }, undefined)).toBe("none");
    expect(workKind(undefined, { landState: "running" })).toBe("land");
    expect(workKind(undefined, { landState: "pending" })).toBe("land");
    expect(workKind(undefined, { landState: "done", slopeState: "pending", score: 80 })).toBe("slope");
    expect(workKind(undefined, { landState: "done", slopeState: "done", score: 70 })).toBe("none");
  });
});

describe("planWork: the background queue (not only the clicked listing)", () => {
  it("puts the current listing first but keeps every other provisional in the queue", () => {
    const page = [listing("a"), listing("b"), listing("c")];
    const analyses: Record<string, WorkAnalysis> = {
      a: { landState: "pending", score: 90 },
      b: { landState: "pending", score: 40 },
      c: { landState: "pending", score: 70 },
    };
    const plan = planWork({
      page,
      currentKey: "b",
      saved: page.map((l) => rec(l.key, { score: analyses[l.key].score })),
      analysis: (k) => analyses[k],
      scoreOf: (k) => analyses[k]?.score,
    });
    expect(plan.landQueue).toEqual(["b", "a", "c"]); // current first, then by score; nobody dropped
  });

  it("keeps scoring a provisional listing after it leaves the current Zillow page (Top scored / sidebar)", () => {
    const page = [listing("richmond-1"), listing("richmond-2")];
    const saved = [
      rec("richmond-1", { score: 60, final: false, stage: "quick" }),
      rec("richmond-2", { score: 55, final: true, stage: "full" }),
      rec("lex-off-page", { score: 100, final: false, stage: "quick", address: "100 Mann Dr" }),
      rec("lex-final", { score: 70, final: true, stage: "full" }),
    ];
    const plan = planWork({
      page,
      currentKey: "richmond-1",
      saved,
      remembered: [{ key: "lex-off-page", lat: 38.03, lon: -84.5, listPrice: 300_000 }],
      analysis: (k) => (k === "richmond-2" || k === "lex-final" ? { landState: "done", slopeState: "done", score: 70 } : { landState: "pending", score: 80 }),
      scoreOf: (k) => saved.find((s) => s.key === k)?.score,
    });
    expect(plan.landQueue).toContain("richmond-1");
    expect(plan.landQueue).toContain("lex-off-page");
    expect(plan.landQueue[0]).toBe("richmond-1");
    expect(plan.landQueue).not.toContain("richmond-2");
    expect(plan.landQueue).not.toContain("lex-final");
    expect(plan.listings.map((l) => l.key)).toContain("lex-off-page");
  });

  it("re-enqueues leftover running items and pending slope after a simulated SW restart (queues + analyses cleared)", () => {
    const saved = [
      rec("running-stuck", { score: 88, final: false, stage: "quick" }),
      rec("slope-pending", { score: 80, final: false, stage: "land" }),
      rec("done", { score: 70, final: true, stage: "full" }),
    ];
    // analyses empty after restart — planWork uses saved.stage/final; running leftover is recovered first
    const recovered: Record<string, WorkAnalysis> = {
      "running-stuck": { landState: recoverLandState("running", 0), score: 88 },
    };
    const plan = planWork({
      page: [listing("done")],
      currentKey: "done",
      saved,
      analysis: (k) => recovered[k],
      scoreOf: (k) => saved.find((s) => s.key === k)?.score,
    });
    expect(plan.landQueue).toEqual(["running-stuck"]);
    expect(plan.slopeQueue).toEqual(["slope-pending"]);
  });
});

describe("view status line", () => {
  it("matches the 478 / 311 / 94 / 217 / 167 breakdown in plain words", () => {
    const rows = [
      ...Array.from({ length: 94 }, () => ({ score: 70, final: true })),
      ...Array.from({ length: 217 }, () => ({ score: 100, final: false })),
      ...Array.from({ length: 167 }, () => ({ score: undefined })),
    ];
    const s = viewStats(rows);
    expect(s).toEqual({ total: 478, scored: 311, final: 94, quick: 217, unscored: 167 });
    expect(formatViewStatus(s)).toBe("478 listings · 311 scored: 94 final, 217 quick · 167 can't be scored (no price/value)");
  });

  it("omits the unscored clause when every listing has a score", () => {
    expect(formatViewStatus({ total: 10, scored: 10, final: 10, quick: 0, unscored: 0 })).toBe(
      "10 listings · 10 scored: 10 final, 0 quick",
    );
  });
});

describe("content-script republish", () => {
  const base = { sig: "same", lastSig: "same", now: 20_000, lastPublish: 0 };
  it("does not wait for a click: republishes while badges are still Quick, even after they have a score", () => {
    // The bug: only data-state=pending ("Scoring…") retried, so once a quick score landed the SW was never woken.
    expect(shouldRepublish({ ...base, pending: false, provisional: true })).toBe(true);
    expect(shouldRepublish({ ...base, pending: false, provisional: false })).toBe(false);
    expect(shouldRepublish({ ...base, pending: true, provisional: false, now: 1_000 })).toBe(false);
    expect(shouldRepublish({ sig: "new", lastSig: "old", pending: false, provisional: false, now: 0, lastPublish: 0 })).toBe(true);
  });
});
