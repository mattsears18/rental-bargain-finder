/** RentCast GET /v1/listings/sale record, per https://developers.rentcast.io/reference/property-listings-schema */
export interface RentcastContact {
  name?: string;
  phone?: string;
  email?: string;
  website?: string;
}

export interface RentcastHistoryEntry {
  event?: string;
  price?: number;
  listingType?: string;
  listedDate?: string;
  removedDate?: string | null;
  daysOnMarket?: number;
}

export interface RentcastListing {
  id: string;
  formattedAddress?: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  state?: string;
  stateFips?: string;
  zipCode?: string;
  county?: string;
  countyFips?: string;
  latitude?: number;
  longitude?: number;
  propertyType?: string;
  bedrooms?: number;
  bathrooms?: number;
  squareFootage?: number;
  lotSize?: number;
  yearBuilt?: number;
  hoa?: { fee?: number };
  status?: string;
  price?: number;
  listingType?: string;
  listedDate?: string | null;
  removedDate?: string | null;
  createdDate?: string | null;
  lastSeenDate?: string | null;
  daysOnMarket?: number;
  mlsName?: string;
  mlsNumber?: string;
  listingAgent?: RentcastContact;
  listingOffice?: RentcastContact;
  builder?: { name?: string; development?: string; phone?: string; website?: string };
  history?: Record<string, RentcastHistoryEntry>;
}
