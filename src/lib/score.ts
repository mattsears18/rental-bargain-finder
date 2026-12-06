import { clamp, median } from "./geo";
import type {
  BargainScore,
  Comp,
  Confidence,
  ExpectedParts,
  ScoreInput,
  ScorePart,
} from "./types";

export const COMP_RADIUS_MI = 1;
export const COMP_LOOKBACK_MONTHS = 24;

const WEIGHTS: Record<string, { comps?: number; zestimate?: number; baseline?: number }> = {
  "comps+zestimate+baseline": { comps: 0.5, zestimate: 0.3, baseline: 0.2 },
  "comps+zestimate": { comps: 0.65, zestimate: 0.35 },
  "comps+baseline": { comps: 0.7, baseline: 0.3 },
  "zestimate+baseline": { zestimate: 0.6, baseline: 0.4 },
  comps: { comps: 1 },
  zestimate: { zestimate: 1 },
  baseline: { baseline: 1 },
};

export const KEYWORD_RE =
  /\b(as[-\s]?is|estate|auction|motivated|must sell|foreclosure|short sale|bank[-\s]?owned|reo)\b/i;

export function monthsBetween(isoDate: string, now = new Date()): number {
  const d = new Date(isoDate + (isoDate.length <= 10 ? "T00:00:00" : ""));
  if (Number.isNaN(d.getTime())) return Number.POSITIVE_INFINITY;
  return (now.getTime() - d.getTime()) / (1000 * 60 * 60 * 24 * 30.4375);
}

export function sameClass(a?: string, b?: string): boolean {
  if (!a || !b) return true;
  const norm = (s: string) => {
    const u = s.toUpperCase();
    if (u === "LAND" || u === "VACANT") return "LAND";
    return u[0];
  };
  return norm(a) === norm(b);
}

export function filterComps(
  comps: Comp[],
  opts: { propertyClass?: string; now?: Date; radiusMi?: number; lookbackMonths?: number },
): Comp[] {
  const radius = opts.radiusMi ?? COMP_RADIUS_MI;
  const lookback = opts.lookbackMonths ?? COMP_LOOKBACK_MONTHS;
  return comps.filter((c) => {
    if (!c.price || c.price <= 0) return false;
    if (c.multipleProperties) return false;
    if (c.distanceMi != null && c.distanceMi > radius) return false;
    if (c.date && monthsBetween(c.date, opts.now) > lookback) return false;
    if (!sameClass(opts.propertyClass, c.propertyClass ?? c.reportType)) return false;
    return true;
  });
}

export function compsEstimate(
  comps: Comp[],
  subject: { livingAreaSqft?: number; lotAcres?: number; propertyClass?: string },
): { value: number; n: number; unit: "price" | "perSqft" | "perAcre" } | undefined {
  if (!comps.length) return undefined;
  const isLand =
    subject.propertyClass === "land" ||
    comps.every((c) => c.reportType === "land") ||
    (!subject.livingAreaSqft && subject.lotAcres && subject.lotAcres >= 1 && !subject.propertyClass);
  const withSqft = comps.filter((c) => c.sqft && c.sqft > 0);
  const withAcres = comps.filter((c) => c.acres && c.acres > 0);

  if (isLand && subject.lotAcres && withAcres.length >= 2) {
    const ppa = median(withAcres.map((c) => c.price / (c.acres as number)))!;
    return { value: ppa * subject.lotAcres, n: withAcres.length, unit: "perAcre" };
  }
  if (subject.livingAreaSqft && withSqft.length >= 3) {
    const pps = median(withSqft.map((c) => c.price / (c.sqft as number)))!;
    return { value: pps * subject.livingAreaSqft, n: withSqft.length, unit: "perSqft" };
  }
  if (subject.lotAcres && withAcres.length >= 3 && (isLand || !subject.livingAreaSqft)) {
    const ppa = median(withAcres.map((c) => c.price / (c.acres as number)))!;
    return { value: ppa * subject.lotAcres, n: withAcres.length, unit: "perAcre" };
  }
  const mid = median(comps.map((c) => c.price));
  if (mid == null) return undefined;
  return { value: mid, n: comps.length, unit: "price" };
}

/**
 * Fayette weekly reports have prices but no living area, so a homes comp is a plain median sale price. That ignores the
 * size of THIS home (a $135k bungalow looks like a steal against a $400k median). When we only have a size-blind
 * median and the page has a Zestimate, keep the comp within ±30% of it, and flag it so confidence is capped at medium.
 */
export const SIZE_BLIND_BAND = 0.3;

function blendExpected(input: ScoreInput, used: Comp[]) {
  let ce: (NonNullable<ReturnType<typeof compsEstimate>> & { sizeBlind?: boolean }) | undefined = compsEstimate(used, input);
  if (ce && ce.unit === "price" && input.livingAreaSqft) {
    ce = { ...ce, sizeBlind: true };
    if (input.zestimate && input.zestimate > 0) {
      const lo = input.zestimate * (1 - SIZE_BLIND_BAND);
      const hi = input.zestimate * (1 + SIZE_BLIND_BAND);
      ce.value = Math.min(hi, Math.max(lo, ce.value));
    }
  }
  const baseline =
    input.acsMedian != null
      ? input.acsMedian * (input.fhfaFactor != null && input.fhfaFactor > 0 ? input.fhfaFactor : 1)
      : undefined;
  const has = {
    comps: ce != null,
    zestimate: input.zestimate != null && input.zestimate > 0,
    baseline: baseline != null && baseline > 0,
  };
  const key = [
    has.comps ? "comps" : "",
    has.zestimate ? "zestimate" : "",
    has.baseline ? "baseline" : "",
  ]
    .filter(Boolean)
    .join("+");
  const w = WEIGHTS[key];
  if (!w) return { expected: undefined as number | undefined, parts: {} as ExpectedParts, key };
  const parts: ExpectedParts = {};
  if (w.comps && ce) parts.comps = { value: ce.value, weight: w.comps, n: ce.n, unit: ce.unit, sizeBlind: ce.sizeBlind };
  if (w.zestimate && input.zestimate) parts.zestimate = { value: input.zestimate, weight: w.zestimate };
  if (w.baseline && baseline) parts.baseline = { value: baseline, weight: w.baseline };
  const expected =
    (parts.comps ? parts.comps.weight * parts.comps.value : 0) +
    (parts.zestimate ? parts.zestimate.weight * parts.zestimate.value : 0) +
    (parts.baseline ? parts.baseline.weight * parts.baseline.value : 0);
  return { expected, parts, key };
}

export function landPenalties(input: ScoreInput): ScorePart[] {
  const out: ScorePart[] = [];
  const f = input.flood;
  if (f) {
    const zone = (f.zone || "").toUpperCase();
    const sub = (f.subtype || "").toUpperCase();
    const isway = f.floodway || sub.includes("FLOODWAY");
    if (isway) out.push({ id: "floodway", label: "Floodway", points: -25 });
    else if (zone === "A" || zone === "AE" || zone === "AH" || zone === "AO" || zone === "VE")
      out.push({ id: "flood-sfha", label: `Flood zone ${zone}`, points: -15 });
    else if (zone === "X" && (sub.includes("0.2") || sub.includes("500") || sub.includes("SHADED")))
      out.push({ id: "flood-500", label: "0.2% annual-chance flood zone", points: -5 });
  }
  if (input.slopePct != null) {
    if (input.slopePct >= 15) out.push({ id: "slope-steep", label: `Steep slope (${Math.round(input.slopePct)}%)`, points: -12 });
    else if (input.slopePct >= 8)
      out.push({ id: "slope-mod", label: `Moderate slope (${Math.round(input.slopePct)}%)`, points: -6 });
  }
  if (input.septic === "very limited")
    out.push({ id: "septic-very", label: "Septic: very limited soils", points: -15 });
  else if (input.septic === "somewhat limited")
    out.push({ id: "septic-some", label: "Septic: somewhat limited soils", points: -6 });
  for (const s of input.epaSites ?? []) {
    const close = s.distanceMi <= 0.25;
    const far = s.distanceMi > 0.25 && s.distanceMi <= 0.5;
    if (!close && !far) continue;
    const severe = s.kind === "superfund" || s.kind === "npl" || s.kind === "rcra";
    const pts = (severe ? -15 : -8) * (far ? 0.5 : 1);
    const already = out.find((p) => p.id.startsWith("epa-") && p.points <= pts);
    // Keep the single worst EPA penalty rather than stacking every nearby site.
    if (already) continue;
    out.push({
      id: `epa-${s.kind}-${close ? "close" : "far"}`,
      label: `EPA ${s.kind} site ${s.distanceMi.toFixed(2)} mi away`,
      points: pts,
    });
  }
  // If several EPA sites, keep the worst only
  const epa = out.filter((p) => p.id.startsWith("epa-")).sort((a, b) => a.points - b.points);
  if (epa.length > 1) {
    const keep = epa[0];
    for (const p of epa.slice(1)) {
      const i = out.indexOf(p);
      if (i >= 0) out.splice(i, 1);
    }
    void keep;
  }
  if (input.roadFrontage === false)
    out.push({ id: "no-frontage", label: "No road frontage", points: -12 });
  return out;
}

export function sellerBonuses(input: ScoreInput): ScorePart[] {
  const out: ScorePart[] = [];
  if (input.daysOnMarket != null && input.areaMedianDom && input.areaMedianDom > 0) {
    const ratio = input.daysOnMarket / input.areaMedianDom;
    if (ratio > 2) out.push({ id: "dom", label: "Days on market more than twice the area median", points: 8 });
    else if (ratio > 1.5)
      out.push({ id: "dom", label: "Days on market above 1.5× the area median", points: 5 });
  }
  const cuts = input.priceCuts ?? [];
  if (cuts.length) {
    const total = cuts.reduce((s, c) => s + Math.abs(c.amount), 0);
    const original = input.originalList ?? (input.listPrice + total);
    let pts = 3 * cuts.length;
    if (original > 0 && total / original >= 0.1) pts += 2;
    pts = Math.min(10, pts);
    out.push({
      id: "cuts",
      label: `${cuts.length} price cut${cuts.length === 1 ? "" : "s"}`,
      points: pts,
    });
  }
  const text = `${(input.keywords ?? []).join(" ")} ${input.description ?? ""}`;
  if (KEYWORD_RE.test(text))
    out.push({ id: "keywords", label: "Motivated-seller wording", points: 5 });
  return out;
}

export function confidenceFor(nComps: number, hasZestimate: boolean, hasBaseline: boolean, thinLand: boolean): Confidence {
  if (thinLand && nComps < 5) return "low";
  if (nComps >= 5) return "high";
  if (nComps >= 2) return "medium";
  if (hasZestimate && hasBaseline) return "medium";
  return "low";
}

export function gapPhrase(gap: number): string {
  const pct = Math.round(Math.abs(gap) * 100);
  if (pct === 0) return "at expected price";
  return gap > 0 ? `${pct}% under expected` : `${pct}% over expected`;
}

export function floodPhrase(input: ScoreInput): string | undefined {
  const f = input.flood;
  if (!f) return undefined;
  const zone = (f.zone || "").toUpperCase();
  const sub = (f.subtype || "").toUpperCase();
  if (f.floodway || sub.includes("FLOODWAY")) return "in a floodway";
  if (zone === "A" || zone === "AE" || zone === "AH" || zone === "AO" || zone === "VE")
    return `flood zone ${zone}`;
  if (zone === "X" && (sub.includes("0.2") || sub.includes("500") || sub.includes("SHADED")))
    return "500-year flood zone";
  if (zone === "X" || zone === "AREA OF MINIMAL FLOOD HAZARD") return "out of flood zone";
  return zone ? `flood zone ${zone}` : undefined;
}

function reasonLine(input: ScoreInput, score: BargainScore, used: Comp[]): string {
  const bits: string[] = [];
  const gapPct = Math.round(Math.abs(score.gap) * 100);
  const unit = score.parts.expected.comps?.unit;
  const vs = unit === "perSqft" || unit === "perAcre" || (used.length && score.parts.expected.comps)
    ? "comps"
    : score.parts.expected.zestimate
      ? "zestimate"
      : "area baseline";
  if (gapPct === 0) bits.push("at expected price");
  else if (score.gap > 0) bits.push(`${gapPct}% under ${vs}`);
  else bits.push(`${gapPct}% over ${vs}`);
  const cuts = score.parts.bonuses.find((b) => b.id === "cuts");
  if (cuts) bits.push(cuts.label);
  if (score.parts.bonuses.some((b) => b.id === "dom")) bits.push("long DOM");
  const flood = floodPhrase(input);
  // Prefer flood on the badge, not always in the reason, unless it's a penalty.
  if (flood && flood !== "out of flood zone") bits.push(flood);
  return bits.join(", ");
}

export function scoreListing(input: ScoreInput, now = new Date()): BargainScore | { error: string } {
  if (!input.listPrice || input.listPrice <= 0) return { error: "No list price" };
  const used = filterComps(input.comps, { propertyClass: input.propertyClass, now });
  const { expected, parts } = blendExpected({ ...input, comps: used }, used);
  if (expected == null || expected <= 0) return { error: "Not enough data to form an expected price" };
  const gap = (expected - input.listPrice) / expected;
  let base = clamp(50 + 200 * gap, 0, 100);
  // With only the tract-level area baseline (no comps, no Zestimate) the gap says little about one home: keep it near neutral.
  const baselineOnly = !parts.comps && !parts.zestimate;
  if (baselineOnly) base = clamp(base, 35, 65);
  const penalties = landPenalties(input);
  const bonuses = sellerBonuses(input);
  const raw =
    base + penalties.reduce((s, p) => s + p.points, 0) + bonuses.reduce((s, p) => s + p.points, 0);
  const score = Math.round(clamp(raw, 0, 100));
  const thinLand =
    input.propertyClass === "land" ||
    ((input.lotAcres ?? 0) >= 5 && !input.livingAreaSqft);
  let confidence = confidenceFor(
    used.length,
    input.zestimate != null,
    input.acsMedian != null,
    thinLand,
  );
  if (parts.comps?.sizeBlind && confidence === "high") confidence = "medium";
  // A size-blind median with no Zestimate to keep it honest is a weak signal.
  if (parts.comps?.sizeBlind && !parts.zestimate) confidence = "low";
  const result: BargainScore = {
    score,
    confidence,
    gap,
    expected,
    list: input.listPrice,
    reason: "",
    badge: "",
    parts: { expected: parts, base, penalties, bonuses },
  };
  result.reason = reasonLine(input, result, used);
  const flood = floodPhrase(input);
  const gapBit = result.reason.split(",")[0];
  // "~" marks low confidence (few comps, or only the area baseline).
  result.badge = [`${confidence === "low" ? "~" : ""}${score}`, baselineOnly ? "area baseline only" : gapBit, flood].filter(Boolean).join(" · ");
  return result;
}
