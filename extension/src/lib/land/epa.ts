import { haversineMiles } from "../geo";
import { cacheGet, cacheSet, coordKey, TTL } from "../cache";
import { fetchThrottled } from "../rate-limit";
import type { EpaSite } from "../types";

const FACILITIES =
  "https://geodata.epa.gov/arcgis/rest/services/OEI/EPA_Locations/MapServer/1/query";
const INTERESTS: { layer: number; kind: EpaSite["kind"] }[] = [
  { layer: 22, kind: "npl" },
  { layer: 21, kind: "superfund" },
  { layer: 20, kind: "rcra" },
  { layer: 15, kind: "rcra" },
];

function kindFrom(attrs: Record<string, unknown>): EpaSite["kind"] {
  const blob = JSON.stringify(attrs).toUpperCase();
  if (/\bNPL\b|NATIONAL PRIORITY/.test(blob)) return "npl";
  if (/SUPERFUND|\bSEMS\b/.test(blob)) return "superfund";
  if (/\bRCRA\b|TSD|CORRECTIVE ACTION/.test(blob)) return "rcra";
  return "other";
}

export async function getEpaSites(lat: number, lon: number): Promise<EpaSite[]> {
  const key = `epa:${coordKey(lat, lon)}`;
  const cached = await cacheGet<EpaSite[]>(key);
  if (cached) return cached;
  const params = new URLSearchParams({
    geometry: `${lon},${lat}`,
    geometryType: "esriGeometryPoint",
    inSR: "4326",
    spatialRel: "esriSpatialRelIntersects",
    distance: "0.5",
    units: "esriSRUnit_StatuteMile",
    outFields: "*",
    returnGeometry: "true",
    outSR: "4326",
    f: "json",
  });
  const sites: EpaSite[] = [];
  const res = await fetchThrottled(`${FACILITIES}?${params}`);
  if (res.ok) {
    const data = (await res.json()) as {
      features?: { attributes: Record<string, unknown>; geometry?: { x: number; y: number } }[];
    };
    for (const f of data.features ?? []) {
      const g = f.geometry;
      const d =
        g && typeof g.y === "number" && typeof g.x === "number"
          ? haversineMiles(lat, lon, g.y, g.x)
          : 0;
      if (d > 0.5) continue;
      const name = String(
        f.attributes.PRIMARY_NAME ?? f.attributes.NAME ?? f.attributes.FACILITY_NAME ?? "EPA facility",
      );
      sites.push({ name, distanceMi: d, kind: kindFrom(f.attributes) });
    }
  }
  // Supplement with NPL / SEMS / RCRA layers when the generic layer has no interest type.
  if (!sites.some((s) => s.kind !== "other")) {
    for (const { layer, kind } of INTERESTS) {
      const url = `https://geodata.epa.gov/arcgis/rest/services/OEI/FRS_INTERESTS/MapServer/${layer}/query?${params}`;
      try {
        const r = await fetchThrottled(url, undefined, 300);
        if (!r.ok) continue;
        const data = (await r.json()) as {
          features?: { attributes: Record<string, unknown>; geometry?: { x: number; y: number } }[];
        };
        for (const f of data.features ?? []) {
          const g = f.geometry;
          const d =
            g && typeof g.y === "number" && typeof g.x === "number"
              ? haversineMiles(lat, lon, g.y, g.x)
              : 0;
          if (d > 0.5) continue;
          sites.push({
            name: String(f.attributes.PRIMARY_NAME ?? f.attributes.NAME ?? kind),
            distanceMi: d,
            kind,
          });
        }
      } catch {
        // Optional layers.
      }
    }
  }
  sites.sort((a, b) => a.distanceMi - b.distanceMi);
  // Dedupe by name+kind
  const seen = new Set<string>();
  const uniq = sites.filter((s) => {
    const k = `${s.kind}:${s.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  await cacheSet(key, uniq, TTL.land);
  return uniq;
}
