/** Seller Hub, as the API answers it (src/modules/seller-hub/seller-platforms.ts holds the same values). */
export type PlatformCategory = 'all' | 'fashion' | 'quick' | 'b2b' | 'network';
export type PlatformMode = 'api' | 'file' | 'ondc' | 'manual';
export type Capability = 'createListing' | 'updatePrice' | 'updateStock' | 'pullOrders' | 'updateOrderStatus';
export type RequirementKey =
  | 'gstin'
  | 'gstin_or_enrolment'
  | 'pan'
  | 'bank'
  | 'pickup_address'
  | 'gst_certificate'
  | 'pan_card'
  | 'cancelled_cheque'
  | 'address_proof'
  | 'business_proof'
  | 'id_proof'
  | 'signature'
  /** Both below in one: only on what was saved before they were two. */
  | 'brand_proof'
  | 'trademark'
  | 'brand_authorisation'
  | 'logo'
  | 'barcode'
  | 'fssai'
  | 'manufacturing_licence'
  | 'legal_metrology'
  | 'iec'
  | 'payoneer'
  | 'tan'
  | 'cin'
  | 'other';
export type ChannelStatus =
  'not_started' | 'documents_ready' | 'applied' | 'under_review' | 'approved' | 'live' | 'suspended';

/** `must`: always asked. `if`: only in the case the note names. `other`: the note is the paper's name. */
export interface PlatformRequirement {
  key: RequirementKey;
  need: 'must' | 'if';
  note?: string;
}

/** `approval` is only asked by a marketplace that approves sellers or brands. */
export type ChecklistStep = 'account' | 'approval' | 'kyc' | 'pickup' | 'first_product';

export type Zone = 'local' | 'regional' | 'national';
export type FeeKind = 'referral' | 'fixed' | 'closing' | 'shipping' | 'collection' | 'setup' | 'listing';
export type Aspect = '1:1' | '3:4' | '4:5' | '2:3' | '4:3';

/** `value` is a percentage for referral and collection, paise for the others. A limit left out does not limit. */
export interface FeeRule {
  kind: FeeKind;
  value: number;
  minPaise?: number | null;
  maxPaise?: number | null;
  category?: string | null;
  minGrams?: number | null;
  maxGrams?: number | null;
  zone?: Zone | null;
  note?: string | null;
}

export interface ListingRules {
  titleMax: number;
  descriptionMax: number;
  bulletsMax: number;
  hsnRequired: boolean;
  gstRequired: boolean;
  weightRequired: boolean;
  eanRequired: boolean;
  bannedWords: string[];
}

export interface ImageRules {
  minPhotos: number;
  maxPhotos: number;
  minPx: number;
  maxKb: number;
  aspect: Aspect | null;
  whiteMain: boolean;
}

/** The same as in src/modules/seller-hub/seller-rules.ts; labels.test.ts compares them. */
export const DEFAULT_LISTING_RULES: ListingRules = {
  titleMax: 150,
  descriptionMax: 2000,
  bulletsMax: 5,
  hsnRequired: true,
  gstRequired: true,
  weightRequired: true,
  eanRequired: false,
  bannedWords: ['best', 'cheapest', 'guaranteed', 'free shipping', '100% original'],
};
export const DEFAULT_IMAGE_RULES: ImageRules = {
  minPhotos: 1,
  maxPhotos: 8,
  minPx: 500,
  maxKb: 10_240,
  aspect: null,
  whiteMain: false,
};

/** What the super admin can change of a marketplace; the API refuses any other field. */
export interface SavePlatform {
  name: string;
  category: PlatformCategory;
  needsApproval: boolean;
  /** The first one is the main way. */
  modes: PlatformMode[];
  capabilities: Capability[];
  apiNote: string;
  requirements: PlatformRequirement[];
  feeNotes: string;
  feeRules: FeeRule[];
  /** GST the marketplace adds to its own fees, in percent. */
  gstOnFeesPct: number;
  /** Only what differs from DEFAULT_LISTING_RULES. */
  listingRules: Partial<ListingRules>;
  /** Only what differs from DEFAULT_IMAGE_RULES. */
  imageRules: Partial<ImageRules>;
  /** Hours from the order to the courier. */
  dispatchSlaHours: number;
  signupUrl: string | null;
  panelUrl: string | null;
  feeSourceUrl: string | null;
  docsSourceUrl: string | null;
  /** YYYY-MM-DD */
  lastVerifiedAt: string;
  isActive: boolean;
}

export interface SellerPlatform extends SavePlatform {
  id: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

/** Where one business stands with one marketplace. No row yet means "not started". */
export interface SellerChannel {
  id: string;
  businessId: string;
  platformId: string;
  status: ChannelStatus;
  doneSteps: ChecklistStep[];
  /** YYYY-MM-DD */
  appliedOn: string | null;
  sellerId: string | null;
  contact: string | null;
  /** The seller panel of this business; null: the shared address of the marketplace. */
  panelUrl: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export type SaveChannel = Partial<
  Pick<SellerChannel, 'status' | 'doneSteps' | 'appliedOn' | 'sellerId' | 'contact' | 'panelUrl' | 'notes'>
>;

export type BusinessType = 'proprietor' | 'partnership' | 'llp' | 'company' | 'huf' | 'trust' | 'other';
/** `apob`: an extra warehouse on the GST registration (additional place of business). */
export type AddressKind = 'registered' | 'pickup' | 'apob';

export interface SellerAddress {
  kind: AddressKind;
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  pincode: string;
}

/** The details of one business. Left out keeps a field, null clears it. */
export interface SaveSellerProfile {
  legalName?: string | null;
  businessType?: BusinessType | null;
  gstin?: string | null;
  enrolmentId?: string | null;
  pan?: string | null;
  brandName?: string | null;
  trademarkNo?: string | null;
  bankHolder?: string | null;
  bankLast4?: string | null;
  bankIfsc?: string | null;
  email?: string | null;
  phone?: string | null;
  addresses?: SellerAddress[];
}

export type SellerProfile = Required<SaveSellerProfile>;

/** What a business can keep a record of; the other requirements are answered in its details. */
export type DocumentType = Exclude<RequirementKey, 'gstin' | 'gstin_or_enrolment' | 'pan' | 'bank' | 'pickup_address'>;

/** "We have this paper", with or without a copy of it. */
export interface SellerDocument {
  id: string;
  type: DocumentType;
  label: string | null;
  number: string | null;
  /** YYYY-MM-DD */
  expiresOn: string | null;
  notes: string | null;
  /** A copy is kept; `documentFile` opens it. */
  hasFile: boolean;
}

export interface SellerDocumentList {
  items: SellerDocument[];
  canUpload: boolean;
  /** Why this server cannot keep copies. */
  uploadBlockedReason: string | null;
}

export type SaveSellerDocument = Pick<SellerDocument, 'type'> &
  Partial<Omit<SellerDocument, 'id' | 'type' | 'hasFile'>>;

/** `check`: Artha cannot match it to one record. `empty`: recorded, but without a number or a copy. */
export type ReadinessState = 'ready' | 'missing' | 'empty' | 'expired' | 'check';

export interface PlatformReadiness {
  platformId: string;
  percent: number;
  items: (PlatformRequirement & { state: ReadinessState })[];
}
