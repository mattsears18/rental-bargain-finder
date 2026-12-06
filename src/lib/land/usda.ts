import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";
import type { SepticRating, SoilInfo } from "../types";

const URL = "https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest";

function rating(raw?: string | null): SepticRating {
  const s = (raw ?? "").toLowerCase();
  if (s.includes("very limited")) return "very limited";
  if (s.includes("somewhat limited")) return "somewhat limited";
  if (s.includes("not limited")) return "not limited";
  return "not rated";
}

export async function getSoil(lat: number, lon: number): Promise<SoilInfo | undefined> {
  const key = `usda:${coordKey(lat, lon)}`;
  const cached = await cacheGet<SoilInfo>(key);
  if (cached) return cached;
  const sql = `SELECT mu.mukey, mu.musym, mu.muname, c.comppct_r, c.compname,
    (SELECT MIN(i.interphrc) FROM cointerp i WHERE i.cokey=c.cokey AND i.ruledepth=0 AND i.mrulename='ENG - Septic Tank Absorption Fields') as septic
    FROM SDA_Get_Mukey_from_intersection_with_WktWgs84('point (${lon} ${lat})') s
    INNER JOIN mapunit mu ON mu.mukey=s.mukey
    INNER JOIN component c ON c.mukey=mu.mukey AND c.majcompflag='Yes'`;
  const body = new URLSearchParams({ format: "JSON", query: sql });
  const res = await fetchThrottled(URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  }, 400);
  if (!res.ok) throw new Error(`USDA HTTP ${res.status}`);
  const data = (await res.json()) as { Table?: (string | number | null)[][] };
  const rows = data.Table ?? [];
  if (!rows.length) return undefined;
  const components = rows.map((r) => ({
    name: String(r[4] ?? ""),
    pct: Number(r[3] ?? 0),
    septic: rating(r[5] != null ? String(r[5]) : undefined),
  }));
  // Most limiting rating among major (rated) components; conservative for septic.
  const rated = components.filter((c) => c.septic !== "not rated");
  const order: SepticRating[] = ["very limited", "somewhat limited", "not limited"];
  const septic =
    rated.sort((a, b) => order.indexOf(a.septic) - order.indexOf(b.septic))[0]?.septic ??
    "not rated";
  const info: SoilInfo = {
    name: String(rows[0][2] ?? ""),
    symbol: String(rows[0][1] ?? ""),
    septic,
    components,
  };
  await cacheSet(key, info, TTL.land);
  return info;
}
