import { destPoint } from "../geo";
import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";

const URL = "https://epqs.nationalmap.gov/v1/json";

async function elevationFeet(lat: number, lon: number): Promise<number | undefined> {
  const params = new URLSearchParams({
    x: String(lon),
    y: String(lat),
    units: "Feet",
    wkid: "4326",
  });
  const res = await fetchThrottled(`${URL}?${params}`, undefined, 150, 8000);
  if (!res.ok) throw new Error(`USGS HTTP ${res.status}`);
  const data = (await res.json()) as { value?: number | string };
  const v = typeof data.value === "number" ? data.value : Number(data.value);
  return Number.isFinite(v) ? v : undefined;
}

/** Slope percent from a 30 m cross of USGS 3DEP point elevations. */
export async function getSlopePct(lat: number, lon: number): Promise<number | undefined> {
  const key = `usgs:${coordKey(lat, lon)}`;
  const cached = await cacheGet<number>(key);
  if (cached != null) return cached;
  const legs = [
    { lat, lon },
    destPoint(lat, lon, 30, 0),
    destPoint(lat, lon, 0, 30),
  ];
  const elev: number[] = [];
  for (const p of legs) {
    const e = await elevationFeet(p.lat, p.lon);
    if (e != null) elev.push(e);
  }
  if (elev.length < 3) return undefined;
  const center = elev[0];
  const rise = Math.max(...elev.map((e) => Math.abs(e - center)));
  const run = 30 * 3.28084; // 30 m in feet
  const pct = (rise / run) * 100;
  await cacheSet(key, pct, TTL.land);
  return pct;
}
