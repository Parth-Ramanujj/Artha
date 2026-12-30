/** Seller Hub listings, as src/modules/seller-hub/listings answers them. Money is paise. */
export type ListingState = 'ready' | 'problems' | 'submitted' | 'live' | 'rejected';
/** What is saved and set by hand; "draft" shows as ready or as problems, worked out by the server. */
export type ListingStatus = 'draft' | 'submitted' | 'live' | 'rejected';
export type FixIn = 'listing' | 'catalog' | 'images' | 'mapping';
export type FileFormat = 'xlsx' | 'csv';

export interface ListingProblem {
  code: string;
  message: string;
  fixIn: FixIn;
  field?: string;
}

/** One SKU as one marketplace would get it. */
export interface ListingRow {
  skuId: string;
  productId: string;
  sku: string;
  name: string;
  color: string | null;
  size: string | null;
  photo: string | null;
  state: ListingState;
  /** Why the marketplace refused it. */
  reason: string | null;
  title: string;
  pricePaise: number | null;
  mrpPaise: number | null;
  ownTitle: string | null;
  ownPricePaise: number | null;
  channelListingId: string | null;
  /** Shown as out of stock there, set by the stock sync. */
  paused: boolean;
  submittedAt: string | null;
  problems: ListingProblem[];
  warnings: ListingProblem[];
  /** In the order of `ListingPreview.columns`. */
  cells: (string | number | null)[];
}

export interface ListingPreview {
  platformId: string;
  /** No bulk upload there: the file is a sheet to type in by hand, and changes no status. */
  byHand: boolean;
  /** Of what the search found, whatever state is chosen. */
  counts: Record<ListingState, number>;
  /** How many SKUs the upload file has, whatever is searched. */
  inFile: number;
  total: number;
  page: number;
  pageSize: number;
  columns: string[];
  rows: ListingRow[];
}

export interface ListingSummary {
  skus: number;
  platforms: ({ platformId: string; name: string; byHand: boolean; inFile: number } & Record<ListingState, number>)[];
}

export interface ListingMatrix {
  total: number;
  page: number;
  pageSize: number;
  platforms: { platformId: string; name: string }[];
  /** `cells` are in the order of `platforms`. */
  rows: { skuId: string; sku: string; name: string; cells: { state: ListingState; problems: number }[] }[];
}

/** Left out: stays. null: back to the catalog. */
export interface SaveListing {
  title?: string | null;
  pricePaise?: number | null;
  status?: ListingStatus;
  reason?: string | null;
  channelListingId?: string | null;
}

export interface MappingColumn {
  name: string;
  field: string | null;
  /** Written where `field` is null or empty. */
  fixed: string | null;
  required: boolean;
  /** Our word → the marketplace's. */
  values: Record<string, string>;
}

export interface ListingField {
  key: string;
  label: string;
}

export interface SaveMapping {
  /** Our category → the marketplace's. */
  categories: Record<string, string>;
  /** Empty: the standard columns. */
  columns: MappingColumn[];
  sheetName: string | null;
  headerRow: number | null;
}

export interface Mapping extends SaveMapping {
  standardColumns: ListingField[];
  fields: ListingField[];
  ownCategories: string[];
}

export interface TemplateColumns {
  sheetName: string | null;
  headerRow: number;
  columns: MappingColumn[];
  /** Headings past the first 300 that were not recognised. */
  leftOut: number;
}

export interface MarketplaceAnswer {
  live: number;
  rejected: number;
  waiting: number;
  /** The headings that were read. */
  columns: { sku: string; status: string; reason: string | null; channelListingId: string | null };
  unknownWords: { word: string; rows: number }[];
  /** The first 100. */
  unknownSkus: string[];
  unknownSkuCount: number;
  notRead: number;
}
