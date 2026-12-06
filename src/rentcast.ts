import { BudgetExceeded, type RequestBudget } from "./budget";
import type { RentcastListing } from "./rentcast-types";

export const RENTCAST_BASE = "https://api.rentcast.io/v1";
export const MAX_PAGE_SIZE = 500;

export interface SearchArea {
  id: "fayette" | "madison";
  latitude: number;
  longitude: number;
  /** Miles. RentCast max is 100. */
  radius: number;
}

/**
 * One circle per county, sized from the Census TIGER county outlines (smallest enclosing circle + 0.35 mi margin):
 * Fayette 12.85 mi and Madison 14.55 mi around the centers below, rounded up to 13.2 and 14.9. Neighboring-county listings inside a circle are
 * dropped later by the polygon filter; listings in the overlap are de-duplicated by RentCast id.
 */
export const DEFAULT_AREAS: SearchArea[] = [
  { id: "fayette", latitude: 38.0291, longitude: -84.4262, radius: 13.2 },
  { id: "madison", latitude: 37.7236, longitude: -84.267, radius: 14.9 },
];

export type SaleQuery = Record<string, string | number | boolean>;
export interface SalePage {
  listings: RentcastListing[];
  /** From the X-Total-Count header when includeTotalCount=true. */
  totalCount?: number;
}
export interface Transport {
  getSalePage(query: SaleQuery): Promise<SalePage>;
}

export class RentcastAuthError extends Error {}

export interface LiveOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  budget: RequestBudget;
  /** Hard API limit is 20 req/s per key; we are sequential and much slower than that. */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Live RentCast transport. Every HTTP request is counted against the budget BEFORE it is sent. */
export class RentcastTransport implements Transport {
  private lastAt = 0;
  constructor(private o: LiveOptions) {}

  async getSalePage(query: SaleQuery): Promise<SalePage> {
    const url = new URL(`${this.o.baseUrl ?? RENTCAST_BASE}/listings/sale`);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const f = this.o.fetchImpl ?? fetch;
    const sleep = this.o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    for (let attempt = 0; attempt < 2; attempt++) {
      const wait = this.lastAt + (this.o.minIntervalMs ?? 150) - Date.now();
      if (wait > 0) await sleep(wait);
      this.o.budget.reserve({ path: `/listings/sale?${[...url.searchParams.keys()].filter((k) => k !== "latitude" && k !== "longitude").map((k) => `${k}=${url.searchParams.get(k)}`).join("&")}`, status: "error", note: attempt ? "retry" : undefined });
      this.lastAt = Date.now();
      let res: Response;
      try {
        res = await f(url, { headers: { Accept: "application/json", "X-Api-Key": this.o.apiKey } });
      } catch (e) {
        this.o.budget.settle("error", e instanceof Error ? e.message : String(e));
        if (attempt === 0) continue;
        throw e;
      }
      this.o.budget.settle(res.status);
      if (res.status === 401 || res.status === 403) {
        throw new RentcastAuthError(`RentCast rejected the API key (HTTP ${res.status}). Check RENTCAST_API_KEY.`);
      }
      if ((res.status === 429 || res.status >= 500) && attempt === 0) {
        await sleep(res.status === 429 ? 1100 : 2000);
        continue;
      }
      if (!res.ok) throw new Error(`RentCast HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as unknown;
      if (!Array.isArray(body)) throw new Error("RentCast sale-listings response was not an array");
      const total = res.headers.get("x-total-count");
      return { listings: body as RentcastListing[], totalCount: total != null ? Number(total) : undefined };
    }
    throw new Error("unreachable");
  }
}

export type PullMode = "full" | "new";

export interface PullOptions {
  mode: PullMode;
  /** For mode "new": only listings first listed in the last N days (RentCast `daysOld=*:N`). */
  newDays?: number;
  pageSize?: number;
  /** Safety valve against a runaway loop. */
  maxPagesPerArea?: number;
}

export interface AreaPull {
  area: SearchArea;
  listings: RentcastListing[];
  requests: number;
  totalCount?: number;
  /** False when stopped early (budget, error): the result must not be used to mark anything delisted. */
  complete: boolean;
  error?: string;
}

export function saleQuery(area: SearchArea, o: PullOptions, offset: number, first: boolean): SaleQuery {
  const q: SaleQuery = {
    latitude: area.latitude,
    longitude: area.longitude,
    radius: area.radius,
    status: "Active",
    limit: o.pageSize ?? MAX_PAGE_SIZE,
    offset,
  };
  if (o.mode === "new") q.daysOld = `*:${o.newDays ?? 3}`;
  if (first) q.includeTotalCount = true;
  return q;
}

export async function pullArea(area: SearchArea, transport: Transport, budget: RequestBudget, o: PullOptions): Promise<AreaPull> {
  const limit = o.pageSize ?? MAX_PAGE_SIZE;
  const maxPages = o.maxPagesPerArea ?? 20;
  const out: AreaPull = { area, listings: [], requests: 0, complete: false };
  for (let page = 0; page < maxPages; page++) {
    if (!budget.canSpend(1)) {
      out.error = `budget exhausted after ${out.requests} request(s) for ${area.id}`;
      return out;
    }
    let res: SalePage;
    try {
      res = await transport.getSalePage(saleQuery(area, o, page * limit, page === 0));
    } catch (e) {
      if (e instanceof RentcastAuthError) throw e;
      out.error = e instanceof BudgetExceeded ? e.message : e instanceof Error ? e.message : String(e);
      return out;
    }
    out.requests++;
    if (page === 0) out.totalCount = res.totalCount;
    out.listings.push(...res.listings);
    // A short page means the end. If the total is known, also stop when we have it all (saves a request on an exact multiple).
    if (res.listings.length < limit) {
      out.complete = true;
      return out;
    }
    if (out.totalCount != null && out.listings.length >= out.totalCount) {
      out.complete = true;
      return out;
    }
  }
  out.error = `hit maxPagesPerArea=${maxPages} for ${area.id}`;
  return out;
}

/** Best-case and worst-case request counts for a full pull given per-area listing totals (500 per request). */
export function requestsForTotals(totals: number[], pageSize = MAX_PAGE_SIZE): number {
  return totals.reduce((s, t) => s + Math.max(1, Math.ceil(t / pageSize)), 0);
}

export interface PullAllResult {
  listings: RentcastListing[];
  areas: AreaPull[];
  requests: number;
  complete: boolean;
}

export async function pullAll(areas: SearchArea[], transport: Transport, budget: RequestBudget, o: PullOptions): Promise<PullAllResult> {
  const pulls: AreaPull[] = [];
  for (const a of areas) pulls.push(await pullArea(a, transport, budget, o));
  return {
    listings: pulls.flatMap((p) => p.listings),
    areas: pulls,
    requests: pulls.reduce((s, p) => s + p.requests, 0),
    complete: pulls.every((p) => p.complete),
  };
}
