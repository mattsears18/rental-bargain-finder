import fs from "node:fs";
import { haversineMiles } from "@engine/geo";
import type { RentcastListing } from "./rentcast-types";
import type { SalePage, SaleQuery, Transport } from "./rentcast";

/**
 * Serves a static array of schema-shaped sale listings with the semantics documented for GET /v1/listings/sale:
 * latitude/longitude/radius circle, status (default Active), daysOld range, sort by lastSeenDate desc,
 * limit (1-500) / offset paging, X-Total-Count when includeTotalCount=true. It counts the requests it served.
 */
export class FixtureTransport implements Transport {
  requests = 0;
  constructor(
    private rows: RentcastListing[],
    private now = new Date(),
  ) {}

  static fromFile(file: string, now?: Date): FixtureTransport {
    return new FixtureTransport(JSON.parse(fs.readFileSync(file, "utf8")) as RentcastListing[], now);
  }

  setRows(rows: RentcastListing[]): void {
    this.rows = rows;
  }

  async getSalePage(q: SaleQuery): Promise<SalePage> {
    this.requests++;
    const status = String(q.status ?? "Active");
    let rows = this.rows.filter((r) => (r.status ?? "Active") === status);
    if (q.latitude != null && q.longitude != null && q.radius != null) {
      const lat = Number(q.latitude);
      const lon = Number(q.longitude);
      const radius = Number(q.radius);
      rows = rows.filter(
        (r) => r.latitude != null && r.longitude != null && haversineMiles(lat, lon, r.latitude, r.longitude) <= radius,
      );
    }
    if (q.daysOld != null) {
      const [lo, hi] = String(q.daysOld).split(":");
      rows = rows.filter((r) => {
        if (!r.listedDate) return false;
        const age = Math.max(1, Math.ceil((this.now.getTime() - Date.parse(r.listedDate)) / 864e5));
        return (lo === "*" || lo === undefined || age >= Number(lo)) && (hi === undefined ? age <= Number(lo) : hi === "*" || age <= Number(hi));
      });
    }
    rows = [...rows].sort((a, b) => (Date.parse(b.lastSeenDate ?? "") || 0) - (Date.parse(a.lastSeenDate ?? "") || 0));
    const limit = Math.min(500, Math.max(1, Number(q.limit ?? 50)));
    const offset = Math.max(0, Number(q.offset ?? 0));
    return {
      listings: rows.slice(offset, offset + limit),
      totalCount: String(q.includeTotalCount) === "true" ? rows.length : undefined,
    };
  }
}
