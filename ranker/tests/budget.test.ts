import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BudgetExceeded, cycleStart, RequestBudget } from "../src/budget";
import { FixtureTransport } from "../src/fixture-transport";
import {
  DEFAULT_AREAS,
  pullAll,
  pullArea,
  RentcastAuthError,
  RentcastTransport,
  requestsForTotals,
  saleQuery,
  type SearchArea,
} from "../src/rentcast";
import { rc } from "./helpers";

const AREA: SearchArea = { id: "fayette", latitude: 38.03, longitude: -84.43, radius: 13 };
const many = (n: number) => Array.from({ length: n }, (_, i) => rc({ id: `L${i}`, latitude: 38.03, longitude: -84.43 }));
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ranker-")), "ledger.json");

describe("billing cycle", () => {
  it("starts on the billing day", () => {
    expect(cycleStart(new Date(2026, 11, 6), 1)).toBe("2026-12-01");
    expect(cycleStart(new Date(2026, 11, 6), 15)).toBe("2026-11-15");
    expect(cycleStart(new Date(2026, 11, 15), 15)).toBe("2026-12-15");
    expect(cycleStart(new Date(2026, 0, 3), 15)).toBe("2025-12-15");
  });
});

describe("RequestBudget", () => {
  it("counts per cycle, persists, and refuses to pass the limit", () => {
    const file = tmp();
    const b = new RequestBudget(file, 3, 1, () => new Date(2026, 11, 6));
    b.reserve({ path: "/a", status: "error" });
    b.reserve({ path: "/b", status: "error" });
    expect(b.remaining).toBe(1);
    expect(new RequestBudget(file, 3, 1, () => new Date(2026, 11, 7)).used).toBe(2);
    b.reserve({ path: "/c", status: "error" });
    expect(() => b.reserve({ path: "/d", status: "error" })).toThrow(BudgetExceeded);
    expect(b.used).toBe(3);
  });
  it("resets when the cycle rolls over and can be synced to the dashboard", () => {
    const file = tmp();
    const b = new RequestBudget(file, 50, 1, () => new Date(2026, 11, 6));
    b.setUsed(41);
    expect(b.remaining).toBe(9);
    expect(new RequestBudget(file, 50, 1, () => new Date(2027, 0, 2)).used).toBe(0);
  });
});

describe("request planning", () => {
  it("needs ceil(total/500) requests per circle, at least one", () => {
    expect(requestsForTotals([0, 1])).toBe(2);
    expect(requestsForTotals([500, 501])).toBe(1 + 2);
    expect(requestsForTotals([1200, 800])).toBe(3 + 2);
  });
  it("builds queries from the documented parameters", () => {
    expect(saleQuery(AREA, { mode: "full" }, 0, true)).toEqual({
      latitude: 38.03,
      longitude: -84.43,
      radius: 13,
      status: "Active",
      limit: 500,
      offset: 0,
      includeTotalCount: true,
    });
    const next = saleQuery(AREA, { mode: "new", newDays: 3 }, 500, false);
    expect(next).toMatchObject({ offset: 500, daysOld: "*:3" });
    expect(next.includeTotalCount).toBeUndefined();
  });
  it("default circles stay inside RentCast's 100 mile max radius", () => {
    for (const a of DEFAULT_AREAS) expect(a.radius).toBeLessThanOrEqual(100);
  });
});

describe("pullArea pagination and budgeting", () => {
  it("pages until a short page and spends one request per page", async () => {
    const t = new FixtureTransport(many(1200));
    const b = new RequestBudget(undefined, 50);
    const r = await pullArea(AREA, t, b, { mode: "full", pageSize: 500 });
    expect(r.listings).toHaveLength(1200);
    expect(r.requests).toBe(3);
    expect(t.requests).toBe(3);
    expect(r.totalCount).toBe(1200);
    expect(r.complete).toBe(true);
  });

  it("does not spend an extra request when the total is an exact multiple of the page size", async () => {
    const t = new FixtureTransport(many(1000));
    const r = await pullArea(AREA, t, new RequestBudget(undefined, 50), { mode: "full", pageSize: 500 });
    expect(r.requests).toBe(2);
    expect(r.complete).toBe(true);
  });

  it("stops at the budget, reports incomplete, and sends nothing past the limit", async () => {
    const t = new FixtureTransport(many(1200));
    const b = new RequestBudget(undefined, 50);
    b.setUsed(48); // 2 left, but 3 pages needed
    const key = "k";
    const live = new RentcastTransport({
      apiKey: key,
      budget: b,
      minIntervalMs: 0,
      sleep: async () => {},
      fetchImpl: (async (url: URL) => {
        const page = await t.getSalePage(Object.fromEntries(url.searchParams));
        return new Response(JSON.stringify(page.listings), { status: 200, headers: { "x-total-count": String(page.totalCount ?? "") } });
      }) as unknown as typeof fetch,
    });
    const r = await pullArea(AREA, live, b, { mode: "full", pageSize: 500 });
    expect(r.requests).toBe(2);
    expect(r.complete).toBe(false);
    expect(r.error).toMatch(/budget/);
    expect(b.used).toBe(50);
  });

  it("pullAll is complete only if every circle is", async () => {
    const t = new FixtureTransport(many(10));
    const r = await pullAll(DEFAULT_AREAS, t, new RequestBudget(undefined, 50), { mode: "full" });
    expect(r.requests).toBe(2);
    expect(r.complete).toBe(true);
  });
});

describe("RentcastTransport (mocked HTTP)", () => {
  const mk = (responses: Response[], budget = new RequestBudget(undefined, 50)) => {
    const seen: { url: string; key: string | null }[] = [];
    const t = new RentcastTransport({
      apiKey: "secret-key",
      budget,
      minIntervalMs: 0,
      sleep: async () => {},
      fetchImpl: (async (url: URL, init: RequestInit) => {
        seen.push({ url: url.toString(), key: new Headers(init.headers).get("x-api-key") });
        return responses.shift() ?? new Response("[]", { status: 200 });
      }) as unknown as typeof fetch,
    });
    return { t, seen, budget };
  };

  it("sends X-Api-Key to /v1/listings/sale with the query and parses X-Total-Count", async () => {
    const { t, seen, budget } = mk([new Response(JSON.stringify([rc()]), { status: 200, headers: { "X-Total-Count": "812" } })]);
    const page = await t.getSalePage(saleQuery(AREA, { mode: "full" }, 0, true));
    expect(page.totalCount).toBe(812);
    expect(page.listings).toHaveLength(1);
    expect(seen[0].key).toBe("secret-key");
    const u = new URL(seen[0].url);
    expect(u.origin + u.pathname).toBe("https://api.rentcast.io/v1/listings/sale");
    expect(u.searchParams.get("status")).toBe("Active");
    expect(u.searchParams.get("limit")).toBe("500");
    expect(u.searchParams.get("includeTotalCount")).toBe("true");
    expect(budget.used).toBe(1);
  });

  it("counts a retried 429 as a second request", async () => {
    const { t, budget } = mk([new Response("{}", { status: 429 }), new Response("[]", { status: 200 })]);
    await t.getSalePage({ limit: 1 });
    expect(budget.used).toBe(2);
  });

  it("fails fast on a bad key without retrying", async () => {
    const { t, seen, budget } = mk([new Response("{}", { status: 401 })]);
    await expect(t.getSalePage({ limit: 1 })).rejects.toBeInstanceOf(RentcastAuthError);
    expect(seen).toHaveLength(1);
    expect(budget.used).toBe(1);
  });

  it("never logs the key into the ledger", () => {
    const file = tmp();
    const { t } = mk([new Response("[]", { status: 200 })], new RequestBudget(file, 50));
    return t.getSalePage({ limit: 1 }).then(() => expect(fs.readFileSync(file, "utf8")).not.toContain("secret-key"));
  });
});
