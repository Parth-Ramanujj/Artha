import type {
  AddressKind,
  BusinessType,
  Capability,
  ChannelStatus,
  ChecklistStep,
  DocumentType,
  FeeKind,
  PlatformCategory,
  PlatformMode,
  ReadinessState,
  RequirementKey,
  Zone,
} from '../../types/sellerHub';

// English texts, shown through mt(). labels.test.ts checks the keys against the API and the texts against gu and hi.

export const STATUS_LABEL: Record<ChannelStatus, string> = {
  not_started: 'Not started',
  documents_ready: 'Documents ready',
  applied: 'Applied',
  under_review: 'Under review',
  approved: 'Approved',
  live: 'Live',
  suspended: 'Suspended',
};

export const CATEGORY_LABEL: Record<PlatformCategory, string> = {
  all: 'All categories',
  fashion: 'Fashion and beauty',
  quick: 'Quick commerce',
  b2b: 'B2B and export',
  network: 'Open network',
};

export const MODE_LABEL: Record<PlatformMode, string> = {
  api: 'API',
  file: 'Excel upload',
  ondc: 'ONDC',
  manual: 'By hand',
};

export const CAPABILITY_LABEL: Record<Capability, string> = {
  createListing: 'Create listings',
  updatePrice: 'Change prices',
  updateStock: 'Change stock',
  pullOrders: 'Read orders',
  updateOrderStatus: 'Update orders',
};

export const FEE_LABEL: Record<FeeKind, string> = {
  referral: 'Commission',
  fixed: 'Fixed fee',
  closing: 'Closing fee',
  shipping: 'Shipping',
  collection: 'Payment collection',
  setup: 'One-time setup',
  listing: 'Fee for each listing',
};

export const ZONE_LABEL: Record<Zone, string> = {
  local: 'Same city',
  regional: 'Same state',
  national: 'Rest of India',
};

/** `approval` only for a marketplace that approves sellers or brands. */
export const STEP_LABEL: Record<ChecklistStep, string> = {
  account: 'Seller account created',
  approval: 'Brand or category approved',
  kyc: 'Papers and bank account added in the seller panel',
  pickup: 'Pickup address verified',
  first_product: 'First product listed',
};

export const REQUIREMENT_LABEL: Record<RequirementKey, string> = {
  gstin: 'GSTIN',
  gstin_or_enrolment: 'GSTIN or Enrolment ID/UIN',
  pan: 'PAN',
  bank: 'Bank account',
  pickup_address: 'Pickup address',
  gst_certificate: 'GST certificate',
  pan_card: 'PAN card',
  cancelled_cheque: 'Cancelled cheque',
  address_proof: 'Address proof',
  business_proof: 'Business proof (registration, Udyam or Shop Act)',
  id_proof: 'ID proof (not Aadhaar)',
  signature: 'Signature of the owner or authorised person',
  brand_proof: 'Trademark certificate or brand letter',
  trademark: 'Trademark certificate',
  brand_authorisation: 'Brand authorisation letter',
  logo: 'Brand logo',
  barcode: 'Barcodes (EAN or UPC)',
  fssai: 'FSSAI licence',
  manufacturing_licence: 'Cosmetics manufacturing licence',
  legal_metrology: 'Legal Metrology certificate',
  iec: 'Import Export Code (IEC)',
  payoneer: 'Payoneer account',
  tan: 'TAN',
  cin: 'CIN',
  other: 'Other paper',
};

/** The keys to choose from. Trademark and letter in one stays only where it was saved before they were two papers. */
export const papersToChoose = <K extends string>(labels: Record<K, string>, now: string) =>
  keysOf(labels).filter(k => k !== 'brand_proof' || k === now);

/** Answered in Business details, not by a record in Documents. */
const PROFILE_KEYS: RequirementKey[] = ['gstin', 'gstin_or_enrolment', 'pan', 'bank', 'pickup_address'];

export const DOCUMENT_LABEL = Object.fromEntries(
  Object.entries(REQUIREMENT_LABEL).filter(([key]) => !PROFILE_KEYS.includes(key as RequirementKey)),
) as Record<DocumentType, string>;

export const READINESS_LABEL: Record<ReadinessState, string> = {
  ready: 'Ready',
  missing: 'Missing',
  empty: 'Add its number or a copy',
  expired: 'Expired',
  check: 'Check yourself',
};

export const EXPIRY_LABEL = { expired: 'Expired', soon: 'Expires soon' };

export const BUSINESS_TYPE_LABEL: Record<BusinessType, string> = {
  proprietor: 'Sole proprietor',
  partnership: 'Partnership firm',
  llp: 'LLP',
  company: 'Company (Pvt Ltd or Ltd)',
  huf: 'Hindu Undivided Family (HUF)',
  trust: 'Trust',
  other: 'Other',
};

export const ADDRESS_LABEL: Record<AddressKind, string> = {
  registered: 'Registered address',
  pickup: 'Pickup address',
  apob: 'Extra warehouse on the GST registration (additional place of business)',
};

/** The steps of an application to this marketplace. */
export const stepsOf = (platform: { needsApproval: boolean }) =>
  keysOf(STEP_LABEL).filter(step => step !== 'approval' || platform.needsApproval);

/** The keys of a label map, in the order they are written here. */
export const keysOf = <K extends string>(labels: Record<K, string>) => Object.keys(labels) as K[];

/** Today's date in India, YYYY-MM-DD. */
export const indiaToday = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** More than 90 days since a person last checked a marketplace's rules and fees. */
export const isStale = (lastVerifiedAt: string, today: Date) =>
  Date.parse(indiaToday(today)) - Date.parse(lastVerifiedAt) > 90 * 86_400_000;

/** A paper is still good on its last day, and expires "soon" from 30 days before it. `today` is YYYY-MM-DD. */
export function expiryState(expiresOn: string | null, today: string): keyof typeof EXPIRY_LABEL | null {
  if (!expiresOn) return null;
  const daysLeft = (Date.parse(expiresOn) - Date.parse(today)) / 86_400_000;
  if (daysLeft < 0) return 'expired';
  return daysLeft <= 30 ? 'soon' : null;
}

/** '2026-12-29' as "29 Dec 2026", whatever the time zone of the browser. */
export const dayText = (day: string) =>
  new Date(day).toLocaleDateString('en-IN', { dateStyle: 'medium', timeZone: 'UTC' });

/** A marketplace id made from its name: "Tata Cliq" → "tata-cliq". */
export const idFromName = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '');
