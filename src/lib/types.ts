export type Confidence = "high" | "medium" | "low";
export type PropertyClass = "R" | "C" | "M" | "E" | "land" | string;
export type ReportType = "residential" | "land" | "commercial" | "multifamily";
export type SepticRating = "not limited" | "somewhat limited" | "very limited" | "not rated";

export interface Comp {
  id?: string;
  price: number;
  date?: string;
  address?: string;
  lat?: number;
  lon?: number;
  acres?: number;
  sqft?: number;
  units?: number;
  distanceMi?: number;
  propertyClass?: PropertyClass;
  reportType?: ReportType;
  saleType?: string;
  multipleProperties?: boolean;
  source: "fayette-pva";
}

export interface Listing {
  key: string;
  url?: string;
  zpid?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  lat?: number;
  lon?: number;
  listPrice?: number;
  zestimate?: number;
  livingAreaSqft?: number;
  lotAcres?: number;
  propertyClass?: PropertyClass;
  /** Zillow's homeType (SINGLE_FAMILY, LOT, MULTI_FAMILY, TOWNHOUSE, CONDO, MANUFACTURED, ...). */
  homeType?: string;
  daysOnMarket?: number;
  beds?: number;
  baths?: number;
  /** Zillow's rent Zestimate (monthly), when the page includes one. */
  rentZestimate?: number;
  /** Explicit monthly rents per unit, when listed. */
  unitRents?: number[];
  units?: number;
  taxAnnual?: number;
  taxAssessedValue?: number;
  /** e.g. 0.84 meaning 0.84%. */
  propertyTaxRate?: number;
  originalList?: number;
  priceCuts?: { amount: number; date?: string }[];
  description?: string;
  status?: string;
}

export interface FloodInfo {
  zone: string;
  subtype?: string;
  floodway: boolean;
  sfha: boolean;
}

export interface SoilInfo {
  name?: string;
  symbol?: string;
  septic: SepticRating;
  components?: { name: string; pct: number; septic: SepticRating }[];
}

export interface EpaSite {
  name?: string;
  distanceMi: number;
  kind: "superfund" | "npl" | "rcra" | "other";
}

export interface ParcelInfo {
  county: "fayette" | "madison";
  id: string;
  address?: string;
  acres?: number;
  propertyClass?: string;
  zoning?: string;
  taxDistrict?: string;
  geometry?: GeoJSON.Polygon | GeoJSON.MultiPolygon;
}

export interface LandCheck {
  flood?: FloodInfo;
  soil?: SoilInfo;
  slopePct?: number;
  epaSites?: EpaSite[];
  roadFrontage?: boolean | null;
  roadName?: string;
  slopeSource?: string;
  /** Checks that could not be completed (service down). Shown as a quiet note, never as the main UI. */
  unavailable?: string[];
  parcel?: ParcelInfo;
  acsMedian?: number;
  acsRent?: number;
  acsYear?: number;
  census?: { state: string; county: string; tract: string; blockGroup: string; zip?: string };
  fhfaFactor?: number;
  errors: string[];
}

export interface ScoreInput {
  listPrice: number;
  livingAreaSqft?: number;
  lotAcres?: number;
  propertyClass?: PropertyClass;
  zestimate?: number;
  comps: Comp[];
  acsMedian?: number;
  fhfaFactor?: number;
  flood?: FloodInfo;
  slopePct?: number;
  septic?: SepticRating;
  epaSites?: EpaSite[];
  roadFrontage?: boolean | null;
  daysOnMarket?: number;
  areaMedianDom?: number;
  priceCuts?: { amount: number }[];
  originalList?: number;
  keywords?: string[];
  description?: string;
}

export interface ExpectedParts {
  comps?: { value: number; weight: number; n: number; unit: "price" | "perSqft" | "perAcre"; sizeBlind?: boolean };
  zestimate?: { value: number; weight: number };
  baseline?: { value: number; weight: number };
}

export interface ScorePart {
  id: string;
  label: string;
  points: number;
}

export interface BargainScore {
  score: number;
  confidence: Confidence;
  gap: number;
  expected: number;
  list: number;
  reason: string;
  badge: string;
  parts: {
    expected: ExpectedParts;
    base: number;
    penalties: ScorePart[];
    bonuses: ScorePart[];
  };
}
