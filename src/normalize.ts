import type { Listing, PropertyClass } from "@engine/types";
import type { RentcastListing } from "./rentcast-types";

export interface ListingMeta {
  rentcastId: string;
  propertyType?: string;
  listingType?: string;
  bedrooms?: number;
  bathrooms?: number;
  yearBuilt?: number;
  hoaFee?: number;
  listedDate?: string;
  lastSeenDate?: string;
  mlsName?: string;
  mlsNumber?: string;
  agentName?: string;
  agentPhone?: string;
  agentWebsite?: string;
  officeName?: string;
  zillowUrl?: string;
  /** Price decreases inside the current listing run, from RentCast's `history`. */
  historyCuts: { amount: number; date?: string }[];
}

export interface Normalized {
  key: string;
  listing: Listing;
  meta: ListingMeta;
  latitude: number;
  longitude: number;
  stateFips?: string;
  countyFips?: string;
}

export type DropReason = "not-active" | "no-price" | "no-coordinates" | "no-id";

export const SQFT_PER_ACRE = 43560;

export function propertyClassFor(propertyType?: string, livingArea?: number): PropertyClass | undefined {
  switch (propertyType) {
    case "Land":
      return "land";
    case "Multi-Family":
      return "M";
    case "Single Family":
    case "Condo":
    case "Townhouse":
    case "Manufactured":
    case "Apartment":
      return "R";
    default:
      return livingArea && livingArea > 0 ? "R" : undefined;
  }
}

/** Zillow's address-lookup URL. RentCast returns no listing URL, so this opens the listing when Zillow has it. */
export function zillowUrlFor(addr?: string): string | undefined {
  if (!addr) return undefined;
  const slug = addr
    .replace(/#/g, "")
    .replace(/[^A-Za-z0-9,\s.-]/g, "")
    .replace(/\./g, "")
    .trim()
    .replace(/\s+/g, "-");
  return `https://www.zillow.com/homes/${slug}_rb/`;
}

const day = (iso?: string | null) => (iso ? String(iso).slice(0, 10) : undefined);

/**
 * Current listing run's price path from `history` (keys are YYYY-MM-DD) plus the live `price`.
 * Only entries on/after the current `listedDate` count, so an earlier listing of the same house is not a "price cut".
 */
export function priceRun(rc: RentcastListing): { price: number; date?: string }[] {
  type Row = { price: number; date?: string };
  const listed = day(rc.listedDate);
  const rows: Row[] = Object.entries(rc.history ?? {})
    .filter(([, e]) => typeof e?.price === "number" && e.price > 0)
    .map(([k, e]) => ({ date: k, price: e.price as number }))
    .sort((a, b) => a.date.localeCompare(b.date))
    .filter((r) => !listed || (r.date ?? "") >= listed);
  const last = rows[rows.length - 1];
  if (typeof rc.price === "number" && rc.price > 0 && (!last || last.price !== rc.price)) {
    rows.push({ date: day(rc.lastSeenDate), price: rc.price });
  }
  return rows;
}

export function normalizeListing(
  rc: RentcastListing,
  now = new Date(),
): { ok: true; value: Normalized } | { ok: false; reason: DropReason } {
  if (!rc.id) return { ok: false, reason: "no-id" };
  if ((rc.status ?? "Active") !== "Active") return { ok: false, reason: "not-active" };
  if (typeof rc.price !== "number" || !(rc.price > 0)) return { ok: false, reason: "no-price" };
  if (!Number.isFinite(rc.latitude) || !Number.isFinite(rc.longitude)) return { ok: false, reason: "no-coordinates" };

  const run = priceRun(rc);
  const cuts: { amount: number; date?: string }[] = [];
  for (let i = 1; i < run.length; i++) {
    if (run[i].price < run[i - 1].price) cuts.push({ amount: run[i - 1].price - run[i].price, date: run[i].date });
  }
  const originalList = run.length ? run[0].price : undefined;

  let dom = rc.daysOnMarket;
  const listed = day(rc.listedDate);
  if (typeof dom !== "number" && listed) dom = Math.max(0, Math.floor((now.getTime() - Date.parse(listed)) / 864e5));

  const formatted = rc.formattedAddress ?? [rc.addressLine1, rc.city, `${rc.state ?? ""} ${rc.zipCode ?? ""}`.trim()].filter(Boolean).join(", ");
  const livingAreaSqft = rc.squareFootage && rc.squareFootage > 0 ? rc.squareFootage : undefined;
  const lotAcres = rc.lotSize && rc.lotSize > 0 ? rc.lotSize / SQFT_PER_ACRE : undefined;
  const key = `rc:${rc.id}`;
  const zillowUrl = zillowUrlFor(formatted);

  const listing: Listing = {
    key,
    url: zillowUrl,
    address: formatted,
    city: rc.city,
    state: rc.state,
    zip: rc.zipCode,
    lat: rc.latitude,
    lon: rc.longitude,
    listPrice: rc.price,
    livingAreaSqft,
    lotAcres,
    propertyClass: propertyClassFor(rc.propertyType, livingAreaSqft),
    homeType: rc.propertyType,
    daysOnMarket: dom,
    originalList,
    priceCuts: cuts.length ? cuts : undefined,
    status: "FOR_SALE",
  };

  return {
    ok: true,
    value: {
      key,
      listing,
      latitude: rc.latitude as number,
      longitude: rc.longitude as number,
      stateFips: rc.stateFips,
      countyFips: rc.countyFips,
      meta: {
        rentcastId: rc.id,
        propertyType: rc.propertyType,
        listingType: rc.listingType,
        bedrooms: rc.bedrooms,
        bathrooms: rc.bathrooms,
        yearBuilt: rc.yearBuilt,
        hoaFee: rc.hoa?.fee,
        listedDate: listed,
        lastSeenDate: day(rc.lastSeenDate),
        mlsName: rc.mlsName,
        mlsNumber: rc.mlsNumber,
        agentName: rc.listingAgent?.name,
        agentPhone: rc.listingAgent?.phone,
        agentWebsite: rc.listingAgent?.website,
        officeName: rc.listingOffice?.name,
        zillowUrl,
        historyCuts: cuts,
      },
    },
  };
}

/** Same RentCast id from two overlapping circle searches: keep the record seen most recently (then the richer one). */
export function dedupeById(rows: RentcastListing[]): { unique: RentcastListing[]; duplicates: number } {
  const byId = new Map<string, RentcastListing>();
  let duplicates = 0;
  for (const r of rows) {
    if (!r?.id) continue;
    const prev = byId.get(r.id);
    if (!prev) {
      byId.set(r.id, r);
      continue;
    }
    duplicates++;
    const a = Date.parse(prev.lastSeenDate ?? "") || 0;
    const b = Date.parse(r.lastSeenDate ?? "") || 0;
    if (b > a || (b === a && Object.keys(r).length > Object.keys(prev).length)) byId.set(r.id, r);
  }
  return { unique: [...byId.values()], duplicates };
}
