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
  /** Monthly HOA dues, already normalized from Zillow's fee + frequency. */
  hoaMonthly?: number;
  /** Listing photo from the search card (imgSrc). */
  photoUrl?: string;
  /** Display status from the search card, e.g. "For sale by owner". */
  statusText?: string;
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

export interface EpaSite {
  name?: string;
  distanceMi: number;
  kind: "superfund" | "npl" | "rcra" | "other";
}

export interface LandCheck {
  flood?: FloodInfo;
  slopePct?: number;
  epaSites?: EpaSite[];
  slopeSource?: string;
  /** Checks that could not be completed (service down). Shown as a quiet note, never as the main UI. */
  unavailable?: string[];
  acsRent?: number;
  acsYear?: number;
  errors: string[];
}
