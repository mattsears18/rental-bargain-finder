import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setFayetteBundle, type FayetteSale } from "@engine/comps/fayette-pva";
import { RequestBudget } from "../src/budget";
import { FixtureTransport } from "../src/fixture-transport";
import { runPipeline } from "../src/pipeline";
import { DEFAULT_AREAS } from "../src/rentcast";
import type { RentcastListing } from "../src/rentcast-types";
import { liveDeps, scoreOne, SLOPE_MIN_SCORE } from "../src/scorer";
import { emptyState, type State } from "../src/store";
import { toCsv } from "../src/output";
import { NOW, rc, stubDeps } from "./helpers";
import fixtureRows from "../fixtures/rentcast-sale-listings.json";

const sale = (i: number, lat: number, lon: number, price: number): FayetteSale => ({
  id: `S${i}`,
  price,
  date: "2026-06-15",
  address: `${i} Sold St`,
  reportType: "residential",
  propertyClass: "R",
  lat,
  lon,
  acres: null,
  sqft: null,
});

beforeEach(() => {
  // Official sales within ~0.5 mi of the Lexington test point: a stable, location-only comp set.
  setFayetteBundle({
    generatedAt: "2026-12-01",
    sales: [300000, 310000, 290000, 320000, 305000, 295000].map((p, i) => sale(i, 38.0211 + i * 0.001, -84.4935, p)),
  });
});
afterEach(() => setFayetteBundle(undefined));

const run = (rows: RentcastListing[], state: State, o: Partial<Parameters<typeof runPipeline>[0]> = {}, when = NOW) =>
  runPipeline({
    transport: new FixtureTransport(rows, when),
    budget: new RequestBudget(undefined, 50),
    deps: stubDeps({ acsMedian: 250000 }),
    state,
    areas: DEFAULT_AREAS,
    mode: "full",
    source: "fixtures",
    now: when,
    ...o,
  });

describe("stable scoring: a listing's score depends only on itself and its location", () => {
  const target = rc({ id: "TARGET", price: 210000, latitude: 38.0214, longitude: -84.4935 });
  const filler = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      rc({ id: `F${i}`, price: 150000 + i * 9000, latitude: 38.0211 + (i % 7) * 0.0004, longitude: -84.4935 + (i % 5) * 0.0004, formattedAddress: `${i} Filler St, Lexington, KY 40502` }),
    );

  it("scores the same alone as inside a big batch, in any order, with the real comps source", async () => {
    const alone = await run([target], emptyState(), { deps: { ...stubDeps(), getComps: liveDeps.getComps } });
    const batch = [...filler(25), target];
    const inBatch = await run(batch, emptyState(), { deps: { ...stubDeps(), getComps: liveDeps.getComps } });
    const reversed = await run([...batch].reverse(), emptyState(), { deps: { ...stubDeps(), getComps: liveDeps.getComps } });
    const pick = (r: Awaited<ReturnType<typeof run>>) => r.rows.find((x) => x.rentcastId === "TARGET")!;
    expect(pick(alone).compsCount).toBeGreaterThanOrEqual(3);
    expect(pick(alone).compsPrimary).toBe("fayette-pva");
    for (const other of [pick(inBatch), pick(reversed)]) {
      expect(other.score).toBe(pick(alone).score);
      expect(other.expected).toBe(pick(alone).expected);
      expect(other.reason).toBe(pick(alone).reason);
    }
  });

  it("only ever hands the comps source a location, a county and a property class", async () => {
    const deps = stubDeps();
    await run([...filler(5), target], emptyState(), { deps });
    expect(deps.calls.comps.length).toBe(6);
    for (const q of deps.calls.comps as object[]) expect(Object.keys(q).sort()).toEqual(["county", "lat", "lon", "propertyClass"]);
  });

  it("Madison listings get no official comps and score from the area baseline only", async () => {
    const m = rc({ id: "MAD", latitude: 37.7479, longitude: -84.2947, formattedAddress: "1 Main St, Richmond, KY 40475", city: "Richmond", zipCode: "40475", countyFips: "151", price: 120000 });
    const r = await run([m], emptyState(), { deps: { ...stubDeps(), getComps: liveDeps.getComps } });
    expect(r.rows[0].county).toBe("madison");
    expect(r.rows[0].compsCount).toBe(0);
    expect(r.rows[0].baselineOnly).toBe(true);
    // The gap is clamped to 35-65 before seller bonuses (long DOM etc.), so an area-baseline listing cannot reach the 80s.
    expect(r.rows[0].score).toBeGreaterThanOrEqual(35);
    expect(r.rows[0].score).toBeLessThan(80);
  });

  it("slope is only measured for listings at or above the cut-off, and degraded land data is not reused", async () => {
    const deps = stubDeps();
    const cheap = await scoreOne({ key: "k", lat: 38.0211, lon: -84.4935, listPrice: 900000, livingAreaSqft: 1800, propertyClass: "R", daysOnMarket: 3 }, "fayette", { ...deps, getComps: liveDeps.getComps }, undefined, NOW);
    expect(cheap.stored!.score.score).toBeLessThan(SLOPE_MIN_SCORE);
    expect(deps.calls.slope).toBe(0);
    const good = await scoreOne({ key: "k2", lat: 38.0211, lon: -84.4935, listPrice: 200000, livingAreaSqft: 1800, propertyClass: "R", daysOnMarket: 3 }, "fayette", { ...deps, getComps: liveDeps.getComps }, undefined, NOW);
    expect(good.stored!.score.score).toBeGreaterThanOrEqual(SLOPE_MIN_SCORE);
    expect(deps.calls.slope).toBe(1);

    const down = stubDeps({ unavailable: ["flood zone"] });
    const first = await scoreOne({ key: "k3", lat: 38.0211, lon: -84.4935, listPrice: 200000, propertyClass: "R" }, "fayette", down, undefined, NOW);
    expect(first.stored!.degraded).toBe(true);
    const again = await scoreOne({ key: "k3", lat: 38.0211, lon: -84.4935, listPrice: 200000, propertyClass: "R" }, "fayette", down, first.stored, NOW);
    expect(again.reused).toBe(false);
  });

  it("reuses a finished score while price, status and DOM bucket are unchanged, and rescoring only when they change", async () => {
    const deps = stubDeps();
    const state = emptyState();
    await run([target], state, { deps });
    const landCalls = deps.calls.land;
    const second = await run([target], state, { deps });
    expect(second.summary.counts.scoreReused).toBe(1);
    expect(deps.calls.land).toBe(landCalls);
    const cut = await run([rc({ id: "TARGET", price: 200000, latitude: 38.0214, longitude: -84.4935 })], state, { deps });
    expect(cut.summary.counts.scored).toBe(1);
  });
});

describe("pipeline: county filter, dedupe, drops", () => {
  it("drops neighbors, inactive, unpriced and unlocatable records and de-duplicates the circle overlap", async () => {
    const rows = fixtureRows as unknown as RentcastListing[];
    const r = await run(rows, emptyState());
    const c = r.summary.counts;
    expect(c.fayette + c.madison).toBe(c.inCounties);
    expect(c.outsideCounties).toBeGreaterThanOrEqual(3); // Nicholasville, Georgetown, Winchester, Paris, Lancaster are neighbors
    expect(c.noPrice).toBe(1);
    expect(c.noCoordinates).toBe(0); // a circle search cannot return coordinate-less records; normalize.test covers the drop
    expect(c.duplicatesDropped).toBeGreaterThanOrEqual(1); // the overlap-zone listings come back from both circles
    expect(new Set(r.rows.map((x) => x.key)).size).toBe(r.rows.length);
    expect(r.rows.every((x) => x.county === "fayette" || x.county === "madison")).toBe(true);
    // Wrong county TEXT on a Lexington point does not matter: location wins.
    const liar = r.rows.find((x) => x.rentcastId.startsWith("EDGE-fipsliar"));
    expect(liar?.county).toBe("fayette");
    // Neighbor towns never appear.
    expect(r.rows.some((x) => /Nicholasville|Georgetown|Winchester|Paris|Lancaster/.test(x.address))).toBe(false);
  });

  it("ranks by score, then confidence, then gap, and numbers the rows", async () => {
    const rows = [rc({ id: "A", price: 150000 }), rc({ id: "B", price: 310000 }), rc({ id: "C", price: 220000 })];
    const r = await run(rows, emptyState(), { deps: { ...stubDeps(), getComps: liveDeps.getComps } });
    expect(r.rows.map((x) => x.rank)).toEqual([1, 2, 3]);
    const scores = r.rows.map((x) => x.score);
    expect([...scores].sort((a, b) => b - a)).toEqual(scores);
    expect(r.rows[0].rentcastId).toBe("A");
    expect(r.rows[2].rentcastId).toBe("B");
  });
});

describe("pipeline: new listings, price cuts, delisting across runs", () => {
  const day2 = new Date("2026-12-07T12:00:00-05:00");

  it("flags new listings and price cuts since the last run, and nothing is 'new' on the first run", async () => {
    const state = emptyState();
    const a = rc({ id: "A", price: 250000 });
    const b = rc({ id: "B", price: 260000, latitude: 38.0215 });
    const r1 = await run([a, b], state);
    expect(r1.summary.firstRun).toBe(true);
    expect(r1.rows.some((x) => x.isNew)).toBe(false);

    const aCut = rc({ id: "A", price: 235000 });
    const c = rc({ id: "C", price: 270000, latitude: 38.0216 });
    const r2 = await run([aCut, b, c], state, {}, day2);
    const byId = (id: string) => r2.rows.find((x) => x.rentcastId === id)!;
    expect(byId("C").isNew).toBe(true);
    expect(byId("A").isNew).toBe(false);
    expect(byId("A").priceCutSinceLastRun).toMatchObject({ from: 250000, to: 235000 });
    expect(byId("B").priceCutSinceLastRun).toBeUndefined();
    expect(r2.summary.counts.newListings).toBe(1);
    expect(r2.summary.counts.priceCutsSinceLastRun).toBe(1);
    expect(state.listings["rc:A"].priceHistory.map((p) => p.price)).toEqual([250000, 235000]);
    expect(state.listings["rc:A"].firstSeen).toBe("2026-12-06");
    expect(state.listings["rc:A"].lastSeen).toBe("2026-12-07");
  });

  it("a price increase is not a cut", async () => {
    const state = emptyState();
    await run([rc({ id: "A", price: 250000 })], state);
    const r2 = await run([rc({ id: "A", price: 260000 })], state, {}, day2);
    expect(r2.rows[0].priceCutSinceLastRun).toBeUndefined();
  });

  it("delists only after a COMPLETE full pull", async () => {
    const state = emptyState();
    await run([rc({ id: "A" }), rc({ id: "B", latitude: 38.0215 })], state);
    // Full + complete: B vanished, so it is delisted and leaves the ranking.
    const r2 = await run([rc({ id: "A" })], state, {}, day2);
    expect(r2.summary.counts.delisted).toBe(1);
    expect(r2.rows.map((x) => x.rentcastId)).toEqual(["A"]);
    expect(state.listings["rc:B"].active).toBe(false);
    expect(r2.removed[0].key).toBe("rc:B");
    // It comes back later: active again, not "new", and its history is intact.
    const r3 = await run([rc({ id: "A" }), rc({ id: "B", latitude: 38.0215 })], state, {}, new Date("2026-12-08T12:00:00-05:00"));
    expect(r3.rows.map((x) => x.rentcastId).sort()).toEqual(["A", "B"]);
    expect(r3.rows.find((x) => x.rentcastId === "B")!.isNew).toBe(false);
  });

  it("an incomplete pull (budget ran out) and a 'new only' pull never delist anything", async () => {
    const state = emptyState();
    await run([rc({ id: "A" }), rc({ id: "B", latitude: 38.0215 })], state);
    const tiny = new RequestBudget(undefined, 1); // only 1 of the 2 circle requests is affordable
    const live = {
      requests: 0,
      async getSalePage() {
        tiny.reserve({ path: "x", status: 200 });
        return { listings: [rc({ id: "A" })] };
      },
    };
    const partial = await run([], state, { transport: live, budget: tiny }, day2);
    expect(partial.summary.pullComplete).toBe(false);
    expect(partial.summary.counts.delisted).toBe(0);
    expect(state.listings["rc:B"].active).toBe(true);

    const newOnly = await run([rc({ id: "A" })], state, { mode: "new" }, new Date("2026-12-08T12:00:00-05:00"));
    expect(newOnly.summary.counts.delisted).toBe(0);
    expect(state.listings["rc:B"].active).toBe(true);
  });

  it("drops listings from the ranking once they have not been seen for the staleness window", async () => {
    const state = emptyState();
    await run([rc({ id: "A" })], state);
    const later = new Date("2026-12-30T12:00:00-05:00");
    const r = await run([], state, { mode: "new" }, later);
    expect(r.rows).toHaveLength(0);
  });
});

describe("outputs", () => {
  it("writes a CSV with one row per ranked listing, quoting commas, and a link per row", async () => {
    const r = await run([rc({ id: "A", price: 250000 }), rc({ id: "B", formattedAddress: 'Say "hi" Rd, Lexington, KY 40502', latitude: 38.0215 })], emptyState());
    const csv = toCsv(r.rows);
    const lines = csv.trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0].startsWith("rank,score,confidence,county,address")).toBe(true);
    expect(csv).toContain('"Say ""hi"" Rd, Lexington, KY 40502"');
    expect(csv).toContain("https://www.zillow.com/homes/");
  });
});
