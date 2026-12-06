export interface HpiPoint {
  year: number;
  hpi: number;
}
export interface HpiQuarter {
  year: number;
  quarter: number;
  hpi: number;
}
export interface HpiBundle {
  zipAnnual: Record<string, HpiPoint[]>;
  quarterly: {
    state_KY: HpiQuarter[];
    msa_lexington: HpiQuarter[];
  };
}

function annualAt(series: HpiPoint[] | undefined, year: number): number | undefined {
  if (!series?.length) return undefined;
  const exact = series.find((p) => p.year === year);
  if (exact) return exact.hpi;
  // nearest earlier year
  const earlier = [...series].filter((p) => p.year <= year).sort((a, b) => b.year - a.year)[0];
  return earlier?.hpi;
}

function quarterAt(series: HpiQuarter[] | undefined, year: number, quarter: number): number | undefined {
  if (!series?.length) return undefined;
  const exact = series.find((p) => p.year === year && p.quarter === quarter);
  if (exact) return exact.hpi;
  const earlier = [...series]
    .filter((p) => p.year < year || (p.year === year && p.quarter <= quarter))
    .sort((a, b) => a.year - b.year || a.quarter - b.quarter)
    .at(-1);
  return earlier?.hpi;
}

/** Factor that trends an ACS median from `fromYear` to the latest HPI period. */
export function hpiFactor(
  bundle: HpiBundle,
  opts: { zip?: string; countyFips?: string; fromYear: number },
): { factor: number; series: string } {
  const zip = opts.zip ? bundle.zipAnnual[opts.zip] : undefined;
  const lastZipYear = zip?.at(-1)?.year;
  let factor = 1;
  let series = "none";
  if (zip && lastZipYear) {
    const from = annualAt(zip, opts.fromYear);
    const to = annualAt(zip, lastZipYear);
    if (from && to) {
      factor *= to / from;
      series = `zip-${opts.zip}`;
    }
  }
  const useMsa = opts.countyFips === "21067" || series.startsWith("zip-405");
  const q = useMsa ? bundle.quarterly.msa_lexington : bundle.quarterly.state_KY;
  const qName = useMsa ? "msa-lexington" : "state-KY";
  if (q?.length) {
    const startYear = lastZipYear && series !== "none" ? lastZipYear : opts.fromYear;
    const start = quarterAt(q, startYear, 4);
    const latest = q[q.length - 1];
    const end = latest?.hpi;
    if (start && end && !(latest.year === startYear && latest.quarter <= 4 && lastZipYear === startYear && series !== "none" && latest.year <= startYear)) {
      if (latest.year > startYear || (latest.year === startYear && latest.quarter > 4)) {
        factor *= end / start;
        series = series === "none" ? qName : `${series}+${qName}`;
      } else if (series === "none") {
        const fromQ = quarterAt(q, opts.fromYear, 2) ?? quarterAt(q, opts.fromYear, 4);
        if (fromQ && end) {
          factor = end / fromQ;
          series = qName;
        }
      }
    } else if (series === "none") {
      const fromQ = quarterAt(q, opts.fromYear, 2) ?? quarterAt(q, opts.fromYear, 4);
      if (fromQ && end) {
        factor = end / fromQ;
        series = qName;
      }
    }
  }
  if (!Number.isFinite(factor) || factor <= 0) return { factor: 1, series: "none" };
  return { factor, series };
}
