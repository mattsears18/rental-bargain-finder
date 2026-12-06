import type { Listing } from "../lib/types";
import type { OnPageSold } from "../lib/comps";

export interface PageSnapshot {
  current?: Listing;
  results: Listing[];
  sold: OnPageSold[];
  url: string;
  title?: string;
}

function money(v: unknown): number | undefined {
  if (typeof v === "number" && v > 0) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[^0-9.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : undefined;
  }
  return undefined;
}

function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.replace(/,/g, ""));
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function fromZillowObj(o: Record<string, unknown>, fallbackKey?: string): Listing | undefined {
  const zpid = o.zpid != null ? String(o.zpid) : undefined;
  const lat = num(o.latitude ?? o.lat ?? (o.latLong as { latitude?: number })?.latitude);
  const lon = num(o.longitude ?? o.lng ?? o.lon ?? (o.latLong as { longitude?: number })?.longitude);
  const hdp = (o.hdpData as { homeInfo?: Record<string, unknown> } | undefined)?.homeInfo;
  const price =
    money(o.unformattedPrice ?? o.price ?? o.unformattedPrice) ??
    money(hdp?.price) ??
    money((o.price as { value?: number })?.value);
  const zestimate = money(o.zestimate ?? hdp?.zestimate);
  let address: string | undefined;
  if (typeof o.address === "string") address = o.address;
  else if (o.address && typeof o.address === "object") {
    const a = o.address as Record<string, unknown>;
    address = [a.streetAddress, a.city, a.state, a.zipcode].filter(Boolean).join(", ") || String(a.address ?? "");
  }
  const living =
    num(o.livingArea ?? o.area ?? hdp?.livingArea) ?? undefined;
  const lotAcres = (() => {
    const acres = num(o.lotAreaValue ?? hdp?.lotAreaValue);
    const unit = String(o.lotAreaUnit ?? hdp?.lotAreaUnits ?? o.lotAreaUnits ?? "");
    if (acres == null) return undefined;
    if (/sqft|sq\.?\s*ft|square/i.test(unit)) return acres / 43560;
    return acres;
  })();
  const cuts: Listing["priceCuts"] = [];
  const vd = o.variableData as { type?: string; text?: string } | undefined;
  if (vd?.type === "PRICE_REDUCTION" && vd.text) {
    const amt = money(vd.text);
    if (amt) cuts.push({ amount: amt });
  }
  if ((o.priceReduction || o.priceChange) && money(o.priceReduction ?? o.priceChange))
    cuts.push({ amount: money(o.priceReduction ?? o.priceChange)! });
  const url = typeof o.detailUrl === "string" ? o.detailUrl : typeof o.url === "string" ? o.url : undefined;
  if (!price && !zpid && lat == null) return undefined;
  if (!price && !address && lat == null) return undefined;
  return {
    key: zpid ? `zpid:${zpid}` : fallbackKey ?? `loc:${lat},${lon},${address ?? ""}`,
    url,
    zpid,
    address,
    zip: typeof o.zipcode === "string" ? o.zipcode : undefined,
    lat: lat ?? (hdp ? num(hdp.latitude) : undefined),
    lon: lon ?? (hdp ? num(hdp.longitude) : undefined),
    listPrice: price,
    zestimate,
    livingAreaSqft: living,
    lotAcres,
    daysOnMarket: num(o.daysOnZillow ?? o.daysOnMarket ?? hdp?.daysOnZillow),
    originalList: money(o.originalList ?? o.listPriceOriginal),
    priceCuts: cuts.length ? cuts : undefined,
    description: typeof o.description === "string" ? o.description : undefined,
    status: typeof o.homeStatus === "string" ? o.homeStatus : typeof o.statusType === "string" ? o.statusType : undefined,
  };
}

function walk(node: unknown, acc: Record<string, unknown>[], depth = 0): void {
  if (depth > 12 || node == null) return;
  if (Array.isArray(node)) {
    for (const x of node) walk(x, acc, depth + 1);
    return;
  }
  if (typeof node !== "object") return;
  const o = node as Record<string, unknown>;
  if (o.zpid != null && (o.unformattedPrice != null || o.price != null || o.latitude != null || o.latLong != null)) {
    acc.push(o);
  }
  for (const v of Object.values(o)) walk(v, acc, depth + 1);
}

function listingsFromJson(data: unknown): Listing[] {
  const objs: Record<string, unknown>[] = [];
  walk(data, objs);
  const out: Listing[] = [];
  const seen = new Set<string>();
  for (const o of objs) {
    const listing = fromZillowObj(o);
    if (!listing) continue;
    if (seen.has(listing.key)) continue;
    seen.add(listing.key);
    out.push(listing);
  }
  return out;
}

function parseScripts(): Listing[] {
  const out: Listing[] = [];
  for (const el of document.querySelectorAll("script")) {
    const id = el.id || "";
    const type = el.type || "";
    if (id === "bf-listings" || id === "__NEXT_DATA__" || type === "application/json" || type === "application/ld+json") {
      try {
        const data = JSON.parse(el.textContent || "null");
        if (id === "bf-listings") {
          const pack = data as { current?: Record<string, unknown>; results?: Record<string, unknown>[] };
          if (pack.current) {
            const c = fromZillowObj(pack.current, "current") ?? (pack.current as unknown as Listing);
            if (c) out.push(c);
          }
          for (const r of pack.results ?? []) {
            const l = fromZillowObj(r) ?? (r as unknown as Listing);
            if (l?.key) out.push(l);
          }
          continue;
        }
        out.push(...listingsFromJson(data));
      } catch {
        // ignore broken JSON
      }
    }
    // Some Zillow pages put searchPageState in a raw script assignment
    const text = el.textContent || "";
    if (text.includes("searchPageState") || text.includes("unformattedPrice")) {
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      if (start >= 0 && end > start && end - start < 5_000_000) {
        try {
          out.push(...listingsFromJson(JSON.parse(text.slice(start, end + 1))));
        } catch {
          // ignore
        }
      }
    }
  }
  return out;
}

function cardsFromDom(): { listing: Listing; el: Element }[] {
  const sels = [
    "article[data-test='property-card']",
    "[data-testid='property-card']",
    "[data-test='property-card']",
    "article.property-card",
    ".list-card",
    "[data-bf-card]",
  ];
  const nodes = new Set<Element>();
  for (const s of sels) document.querySelectorAll(s).forEach((n) => nodes.add(n));
  const out: { listing: Listing; el: Element }[] = [];
  for (const el of nodes) {
    const lat = num(el.getAttribute("data-lat") ?? el.getAttribute("data-latitude"));
    const lon = num(el.getAttribute("data-lon") ?? el.getAttribute("data-longitude"));
    const price = money(
      el.querySelector("[data-test='property-card-price'], .PropertyCardWrapper__StyledPrice, .list-card-price, [data-bf-price]")
        ?.textContent,
    );
    const address =
      el.querySelector("[data-test='property-card-addr'], address, .list-card-addr, [data-bf-address]")?.textContent?.trim() ??
      undefined;
    const href = (el.querySelector("a[href*='_zpid']") as HTMLAnchorElement | null)?.href;
    const zpid = href?.match(/(\d+)_zpid/)?.[1];
    const zestimate = money(el.getAttribute("data-zestimate") ?? el.querySelector("[data-bf-zestimate]")?.textContent);
    if (!price && !zpid && lat == null) continue;
    const listing: Listing = {
      key: zpid ? `zpid:${zpid}` : `dom:${address ?? ""}:${price ?? ""}`,
      url: href,
      zpid,
      address,
      lat: lat ?? undefined,
      lon: lon ?? undefined,
      listPrice: price,
      zestimate,
    };
    (el as HTMLElement).dataset.bfKey = listing.key;
    out.push({ listing, el });
  }
  return out;
}

function soldFromPage(): OnPageSold[] {
  const sold: OnPageSold[] = [];
  const el = document.getElementById("bf-sold");
  if (el?.textContent) {
    try {
      const rows = JSON.parse(el.textContent) as OnPageSold[];
      if (Array.isArray(rows)) sold.push(...rows);
    } catch {
      // ignore
    }
  }
  // Recently sold cards sometimes include a sold date and price
  for (const node of document.querySelectorAll("[data-test='recently-sold'], [data-bf-sold], .property-card")) {
    const status = node.textContent || "";
    if (!/sold/i.test(status) && !node.hasAttribute("data-bf-sold")) continue;
    const price = money(node.querySelector("[data-bf-price], .list-card-price, [data-test='property-card-price']")?.textContent);
    const lat = num(node.getAttribute("data-lat"));
    const lon = num(node.getAttribute("data-lon"));
    const address = node.querySelector("[data-bf-address], address")?.textContent?.trim();
    const date = node.getAttribute("data-sold-date") ?? undefined;
    if (price) sold.push({ price, lat: lat ?? undefined, lon: lon ?? undefined, address, date });
  }
  return sold;
}

function merge(a: Listing, b: Listing): Listing {
  return {
    ...a,
    ...Object.fromEntries(Object.entries(b).filter(([, v]) => v != null && v !== "")),
    key: a.key || b.key,
    priceCuts: a.priceCuts?.length ? a.priceCuts : b.priceCuts,
  } as Listing;
}

export function readPage(): PageSnapshot {
  const fromJson = parseScripts();
  const fromDom = cardsFromDom();
  const byKey = new Map<string, Listing>();
  for (const l of fromJson) byKey.set(l.key, l);
  for (const { listing } of fromDom) {
    const prev = byKey.get(listing.key);
    byKey.set(listing.key, prev ? merge(prev, listing) : listing);
  }
  const results = [...byKey.values()].filter((l) => l.listPrice || l.lat != null);
  const path = location.pathname;
  const isDetail = /\/homedetails\//.test(path) || document.body?.dataset.bfPage === "detail";
  let current: Listing | undefined;
  if (isDetail) {
    current =
      results.find((l) => l.url && path.includes(l.zpid ?? "___")) ??
      results[0] ??
      fromJson[0];
    // Detail-page fallbacks
    if (current) {
      if (!current.listPrice)
        current.listPrice = money(
          document.querySelector("[data-testid='price'], .hdp__sc-1e2q6z_0, span[data-bf-price]")?.textContent,
        );
      if (!current.address)
        current.address = document.querySelector("h1, [data-bf-address]")?.textContent?.trim();
      const zest = document.body.innerText.match(/Zestimate[^\d$]{0,20}(\$[\d,]+)/i);
      if (!current.zestimate && zest) current.zestimate = money(zest[1]);
    }
  }
  return {
    current,
    results,
    sold: soldFromPage(),
    url: location.href,
    title: document.title,
  };
}

export function cardElements(): { key: string; el: Element }[] {
  return cardsFromDom().map(({ listing, el }) => ({ key: listing.key, el }));
}
