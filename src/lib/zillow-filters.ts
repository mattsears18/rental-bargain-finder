/**
 * "Match Zillow filters": read the filters of the Zillow search in a tab from its URL and express them in the Top scored
 * filter model. Pure: it only parses a URL string, it never talks to Zillow.
 *
 * Zillow keeps the search in the `searchQueryState` query parameter, a JSON object:
 *   { usersSearchTerm: "Lexington, KY", filterState: { price: {min, max}, beds: {min}, baths: {min},
 *     lotSize: {min, max} (square feet), doz: {value: "30"}, sf: {value: false}, tow, condo, mf, land, manu, apa, apco } }
 * A property-type key is present with `value: false` only when that type is switched off; absent means included.
 */
import { DEFAULT_FILTERS, type CountyKey, type Filters, type TypeKey } from "./store";

type Obj = Record<string, unknown>;

export interface ZillowMatch {
  /** Every filter except showStale, which is a view option and is left as the user set it. */
  filters: Omit<Filters, "showStale">;
  /** Plain-English list of what was copied, for the panel to show. */
  copied: string[];
  /** Things in the Zillow search the saved dataset cannot be filtered by. */
  ignored: string[];
}

const SQFT_PER_ACRE = 43560;
const KNOWN_COUNTIES: Record<string, CountyKey> = { fayette: "fayette", madison: "madison" };

const num = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const obj = (v: unknown): Obj | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);

function readState(url: URL): Obj | undefined {
  const raw = url.searchParams.get("searchQueryState");
  if (!raw) return undefined;
  for (const text of [raw, safeDecode(raw)]) {
    try {
      const o = obj(JSON.parse(text));
      if (o) return o;
    } catch {
      // try the next form
    }
  }
  return undefined;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** "Lexington, KY" -> city; "40503" -> zip; "Fayette County, KY" -> county. Anything else is not a location we can use. */
function locationFromTerm(term: string): { city?: string; zip?: string; county?: CountyKey; other?: string } {
  const t = term.trim();
  if (/^\d{5}(-\d{4})?$/.test(t)) return { zip: t.slice(0, 5) };
  const county = t.match(/^([A-Za-z .'-]+?)\s+County(?:,\s*[A-Za-z]{2})?$/i);
  if (county) {
    const c = KNOWN_COUNTIES[county[1].trim().toLowerCase()];
    return c ? { county: c } : { other: t };
  }
  const city = t.match(/^([A-Za-z .'-]+?),\s*([A-Za-z]{2})$/);
  if (city) return city[2].toUpperCase() === "KY" ? { city: city[1].trim() } : { other: t };
  return { other: t };
}

/** Zillow's own URLs put the region in the path: /lexington-ky/, /richmond-ky/, /40503/, /fayette-county-ky/. */
function locationFromPath(path: string): ReturnType<typeof locationFromTerm> {
  const seg = path.split("/").filter(Boolean)[0]?.replace(/_rb$/, "");
  if (!seg || /^(homes|for_sale|homedetails)$/.test(seg)) return {};
  if (/^\d{5}$/.test(seg)) return { zip: seg };
  const m = seg.match(/^(.+)-([a-z]{2})$/);
  if (!m) return {};
  if (m[2] !== "ky") return { other: seg };
  const name = m[1];
  const county = name.match(/^(.+)-county$/);
  if (county) {
    const c = KNOWN_COUNTIES[county[1]];
    return c ? { county: c } : { other: seg };
  }
  return { city: titleCase(name.replace(/-/g, " ")) };
}

/** Days-on-Zillow dropdown values: "1", "7", "14", "30", "90", "6m", "12m", "24m", "36m". */
export function dozDays(v: unknown): number | undefined {
  if (typeof v === "number") return v >= 0 ? v : undefined;
  if (typeof v !== "string") return undefined;
  const m = v.trim().match(/^(\d+)\s*(m|mo|months?)?$/i);
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] ? n * 30 : n;
}

const TYPE_KEYS: [string, TypeKey][] = [
  ["sf", "house"],
  ["tow", "townhome"],
  ["condo", "condo"],
  ["mf", "multi"],
  ["land", "land"],
  ["manu", "manufactured"],
];

const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;

/** Returns undefined when the URL is not a Zillow search (a detail page, another site, or no URL). */
export function filtersFromZillowUrl(href: string | undefined): ZillowMatch | undefined {
  if (!href) return undefined;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  if (!/(^|\.)zillow\.com$/i.test(url.hostname)) return undefined;
  if (/^\/homedetails\//.test(url.pathname) || /_zpid\/?$/.test(url.pathname)) return undefined;

  const state = readState(url);
  const fs = obj(state?.filterState) ?? {};
  const copied: string[] = [];
  const ignored: string[] = [];
  const f: Omit<Filters, "showStale"> = {
    county: DEFAULT_FILTERS.county,
    types: [],
    city: "",
    zip: "",
  };

  // Location: the typed search term first, then the path.
  const term = typeof state?.usersSearchTerm === "string" ? state.usersSearchTerm : "";
  const loc = term ? locationFromTerm(term) : locationFromPath(url.pathname);
  if (loc.county) f.county = loc.county;
  if (loc.city) f.city = loc.city;
  if (loc.zip) f.zip = loc.zip;
  if (loc.county) copied.push(`county ${loc.county === "fayette" ? "Fayette" : "Madison"}`);
  if (loc.city) copied.push(`city ${loc.city}`);
  if (loc.zip) copied.push(`ZIP ${loc.zip}`);
  if (loc.other) ignored.push(`location "${loc.other}" is not a city, ZIP or county we can match (map-area searches are not copied)`);

  const price = obj(fs.price);
  f.minPrice = num(price?.min);
  f.maxPrice = num(price?.max);
  if (f.minPrice != null || f.maxPrice != null) copied.push(`price ${f.minPrice != null ? `$${f.minPrice.toLocaleString("en-US")}` : "any"} to ${f.maxPrice != null ? `$${f.maxPrice.toLocaleString("en-US")}` : "any"}`);

  f.minBeds = num(obj(fs.beds)?.min);
  if (f.minBeds != null) copied.push(`${f.minBeds}+ beds`);
  f.minBaths = num(obj(fs.baths)?.min);
  if (f.minBaths != null) copied.push(`${f.minBaths}+ baths`);

  const lot = obj(fs.lotSize);
  const lotMin = num(lot?.min);
  const lotMax = num(lot?.max);
  if (lotMin != null) f.minLot = round(lotMin / SQFT_PER_ACRE, 2);
  if (lotMax != null) f.maxLot = round(lotMax / SQFT_PER_ACRE, 2);
  if (f.minLot != null || f.maxLot != null) copied.push(`lot ${f.minLot ?? "any"} to ${f.maxLot ?? "any"} acres`);

  const doz = dozDays(obj(fs.doz)?.value);
  if (doz != null && doz > 0) {
    f.maxDom = doz;
    copied.push(`listed within ${doz} days`);
  }

  const off = TYPE_KEYS.filter(([k]) => obj(fs[k])?.value === false);
  if (off.length) {
    f.types = TYPE_KEYS.filter(([k]) => obj(fs[k])?.value !== false).map(([, t]) => t);
    copied.push(`types: ${f.types.join(", ") || "none"}`);
  }
  if (obj(fs.rs)?.value === true) ignored.push("this Zillow search shows recently sold homes; saved listings are for sale only");
  if (!copied.length && !ignored.length) copied.push("no filters set on that search (showing everything)");
  return { filters: f, copied, ignored };
}
