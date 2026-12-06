import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";
import type { ParcelInfo } from "../types";

function ringPoints(geom: ParcelInfo["geometry"]): [number, number][] {
  if (!geom) return [];
  const rings =
    geom.type === "Polygon" ? geom.coordinates[0] : geom.coordinates.flatMap((p) => p[0] ?? []);
  return rings as [number, number][];
}

/** True if Overpass finds a public road within 25 m of the pin or parcel edge. */
export async function getRoadFrontage(
  lat: number,
  lon: number,
  parcel?: ParcelInfo,
): Promise<boolean | null> {
  const key = `road:${coordKey(lat, lon)}`;
  const cached = await cacheGet<boolean>(key);
  if (cached != null) return cached;
  const pts = ringPoints(parcel?.geometry);
  const sample = pts.length
    ? [ [lon, lat], pts[0], pts[Math.floor(pts.length / 3)], pts[Math.floor((2 * pts.length) / 3)] ]
    : [[lon, lat]];
  // Query around the pin; 25 m is tight enough to mean frontage, not a nearby street.
  const around = sample
    .map(([x, y]) => `way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service)$"](around:25,${y},${x});`)
    .join("\n");
  const q = `[out:json][timeout:15];(${around});out count;`;
  try {
    const res = await fetchThrottled("https://overpass-api.de/api/interpreter", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ data: q }),
    }, 1000, 8000);
    if (!res.ok) return null;
    const data = (await res.json()) as { elements?: { tags?: { total?: string; ways?: string } }[] };
    const countEl = data.elements?.find((e) => e.tags && ("total" in e.tags || "ways" in e.tags));
    const n = Number(countEl?.tags?.ways ?? countEl?.tags?.total ?? 0);
    const has = n > 0;
    await cacheSet(key, has, TTL.land);
    return has;
  } catch {
    return null;
  }
}
