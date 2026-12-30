import type { FeeRule, ImageRules, ListingRules } from './seller-rules';

export const PLATFORM_CATEGORIES = ['all', 'fashion', 'quick', 'b2b', 'network'] as const;
export type PlatformCategory = (typeof PLATFORM_CATEGORIES)[number];

/** How a listing reaches the marketplace: its API, its upload file, an ONDC seller app, or by hand. */
export const PLATFORM_MODES = ['api', 'file', 'ondc', 'manual'] as const;
export type PlatformMode = (typeof PLATFORM_MODES)[number];

/** What the marketplace's own API offers sellers. */
export const CAPABILITIES = ['createListing', 'updatePrice', 'updateStock', 'pullOrders', 'updateOrderStatus'] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const REQUIREMENT_KEYS = [
  'gstin',
  'gstin_or_enrolment',
  'pan',
  'bank',
  'pickup_address',
  'gst_certificate',
  'pan_card',
  'cancelled_cheque',
  'address_proof',
  'business_proof',
  'id_proof',
  'signature',
  'brand_proof', // both papers below in one: only for what was saved before they were two
  'trademark',
  'brand_authorisation',
  'logo',
  'barcode',
  'fssai',
  'manufacturing_licence',
  'legal_metrology',
  'iec',
  'payoneer',
  'tan',
  'cin',
  'other',
] as const;
export type RequirementKey = (typeof REQUIREMENT_KEYS)[number];

/** Answered by the business details; every other requirement is a paper the business keeps a record of. */
const PROFILE_KEYS = ['gstin', 'gstin_or_enrolment', 'pan', 'bank', 'pickup_address'] as const;
export type DocumentType = Exclude<RequirementKey, (typeof PROFILE_KEYS)[number]>;
export const DOCUMENT_TYPES = REQUIREMENT_KEYS.filter(
  (key): key is DocumentType => !(PROFILE_KEYS as readonly string[]).includes(key),
);

/** `must`: always asked. `if`: only in the case the note names. `other`: the note is the paper's name. */
export interface PlatformRequirement {
  key: RequirementKey;
  need: 'must' | 'if';
  note?: string;
}

export const CHANNEL_STATUSES = [
  'not_started',
  'documents_ready',
  'applied',
  'under_review',
  'approved',
  'live',
  'suspended',
] as const;
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];

/** `approval` is only asked by a marketplace that approves sellers or brands. */
export const CHECKLIST_STEPS = ['account', 'approval', 'kyc', 'pickup', 'first_product'] as const;
export type ChecklistStep = (typeof CHECKLIST_STEPS)[number];

export interface PlatformSeed {
  id: string;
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
  gstOnFeesPct: number;
  listingRules: Partial<ListingRules>;
  imageRules: Partial<ImageRules>;
  dispatchSlaHours: number;
  signupUrl: string | null;
  panelUrl: string | null;
  feeSourceUrl: string | null;
  docsSourceUrl: string | null;
  lastVerifiedAt: string;
}

/** Its owner proves a brand with the trademark, any other seller with a letter of the owner: so only one is always asked. */
const brandPapers = (need: 'must' | 'if', note = '', letter = ''): PlatformRequirement[] => [
  {
    key: 'trademark',
    need,
    note: [note, 'Or a brand authorisation, if the brand is not yours'].filter(Boolean).join('. '),
  },
  { key: 'brand_authorisation', need: 'if', note: ['If the brand is not yours', letter].filter(Boolean).join('. ') },
];

const CHECK = 'Indicative: check it in your seller panel.';
const FREE = { kind: 'referral' as const, value: 0, note: CHECK };

/** Written once to an empty table; after that the super admin's edits are the truth. */
export const SEED_PLATFORMS: PlatformSeed[] = [
  {
    id: 'amazon-in',
    name: 'Amazon India',
    category: 'all',
    needsApproval: false,
    modes: ['api', 'file'],
    capabilities: ['createListing', 'updatePrice', 'updateStock', 'pullOrders'],
    apiNote:
      "Selling Partner API. Artha must first register with Amazon as a public developer and pass a security review. Until then: Amazon's own upload file in Seller Central.",
    requirements: [
      { key: 'gstin', need: 'must' },
      { key: 'bank', need: 'must' },
      { key: 'pickup_address', need: 'must', note: 'In the state of your GSTIN' },
      { key: 'pan', need: 'if', note: 'Instead of a GSTIN, only for GST-exempt goods such as books' },
      { key: 'gst_certificate', need: 'if', note: 'If the GST check fails: form REG-06 with Annexures A and B' },
    ],
    feeNotes:
      'Referral fee 0% under ₹1,000 in most categories since 16 March 2026, and a percentage above that. In some categories 0% stops earlier (books at ₹250; many phone and PC accessories, pet food and supplements at ₹300; many beauty products at ₹500), and in some, such as mobiles and laptops, the fee starts from the first rupee. Closing fee and shipping are extra. 18% GST on all fees.',
    feeRules: [{ ...FREE, maxPaise: 100_000 }],
    gstOnFeesPct: 18,
    listingRules: { titleMax: 200 },
    imageRules: { maxPhotos: 9, minPx: 1000, whiteMain: true },
    dispatchSlaHours: 48,
    signupUrl: 'https://sellercentral.amazon.in/seller/onboarding',
    panelUrl: 'https://sellercentral.amazon.in',
    feeSourceUrl: 'https://sell.amazon.in/fees-and-pricing',
    docsSourceUrl: 'https://sell.amazon.in/sell-online/seller-registration-guide',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'flipkart',
    name: 'Flipkart',
    category: 'all',
    needsApproval: false,
    modes: ['api', 'file'],
    capabilities: ['createListing', 'updatePrice', 'updateStock', 'pullOrders'],
    apiNote:
      'Marketplace Seller API. Artha must first become an approved Flipkart API partner; sellers then connect by login. Never share your own Flipkart API key with anyone: Flipkart forbids it. The API can only list products that already have a Flipkart product id.',
    requirements: [
      { key: 'gstin', need: 'must', note: 'Books may start without it' },
      { key: 'bank', need: 'must' },
      { key: 'pickup_address', need: 'must' },
      { key: 'signature', need: 'must' },
      {
        key: 'gst_certificate',
        need: 'must',
        note: "Named in Flipkart's 2024 guide; its 2026 guide asks only for the GSTIN",
      },
      { key: 'pan_card', need: 'must', note: "Named in Flipkart's 2024 guide" },
      { key: 'address_proof', need: 'must', note: "Named in Flipkart's 2024 guide" },
      { key: 'id_proof', need: 'if', note: 'Some Flipkart guides ask for it' },
      { key: 'cancelled_cheque', need: 'if', note: 'Some Flipkart guides ask for it' },
    ],
    feeNotes:
      'Commission 0% below ₹1,000 in every category, and 0% on all fashion. A fixed fee by seller tier and shipping are extra. A collection fee is named by secondary sources only. 18% GST on fees.',
    feeRules: [
      { ...FREE, maxPaise: 100_000 },
      { ...FREE, category: 'fashion' },
    ],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://seller.flipkart.com',
    panelUrl: 'https://seller.flipkart.com',
    feeSourceUrl: 'https://seller.flipkart.com/fees-and-commission',
    docsSourceUrl: 'https://seller.flipkart.com/seller-blog/flipkart-seller-registration',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'meesho',
    name: 'Meesho',
    category: 'all',
    needsApproval: false,
    modes: ['file'],
    capabilities: ['updateStock', 'pullOrders'],
    apiNote:
      'No public API. Meesho gives order and stock access to approved partners on request (secondary source); creating a catalogue by API was not found.',
    requirements: [
      {
        key: 'gstin_or_enrolment',
        need: 'must',
        note: 'With an Enrolment ID/UIN or a Composition GSTIN you sell only within your own state, up to a yearly sales limit: ₹40 lakh and ₹1.5 crore, half of that in north-eastern states',
      },
      { key: 'bank', need: 'must' },
    ],
    feeNotes: '0% commission. Shipping is charged, with 18% GST on it.',
    feeRules: [FREE],
    gstOnFeesPct: 18,
    listingRules: { titleMax: 100 },
    imageRules: { maxPhotos: 6 },
    dispatchSlaHours: 48,
    signupUrl: 'https://supplier.meesho.com/panel/v3/new/auth/signup',
    panelUrl: 'https://supplier.meesho.com/panel/v3/new/root/login',
    feeSourceUrl: 'https://supplier.meesho.com/pricing',
    docsSourceUrl: 'https://supplier.meesho.com/dont-have-gst',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'jiomart',
    name: 'JioMart',
    category: 'all',
    needsApproval: false,
    modes: ['file'],
    capabilities: ['updateStock', 'pullOrders'],
    apiNote: "API logins come from JioMart's category manager (secondary source). No public documentation was found.",
    requirements: [
      { key: 'gstin', need: 'must', note: 'Books are exempt' },
      { key: 'pan_card', need: 'must' },
      { key: 'address_proof', need: 'must' },
      { key: 'cancelled_cheque', need: 'must' },
      ...brandPapers('if', 'If you sell a brand'),
      { key: 'fssai', need: 'if', note: 'For food' },
    ],
    feeNotes:
      "Commission 0% up to ₹1,000 in most departments; above that 1% to 33.5% by category (phone cases about 25%), so check yours. Under 'Local Shops' and for some goods such as pharmacy, plants, flowers and cakes it starts above ₹300 or from the first rupee. Fixed fee ₹0 up to ₹1,000, ₹30 above. Shipping from ₹38 for the first 0.5 kg. GST is extra.",
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://seller.jiomart.com',
    panelUrl: 'https://seller.jiomart.com',
    feeSourceUrl: 'https://identity.seller.jiomart.com/jiomartseller/fees-and-payments',
    docsSourceUrl: 'https://identity.seller.jiomart.com/jiomartseller/faqs',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'snapdeal',
    name: 'Snapdeal',
    category: 'all',
    needsApproval: false,
    modes: ['file'],
    capabilities: ['createListing', 'updatePrice', 'updateStock', 'pullOrders'],
    apiNote: 'Snapdeal documents a seller API for listings, price, stock and orders; the key is given on request.',
    requirements: [
      { key: 'gstin', need: 'must' },
      { key: 'bank', need: 'must' },
      { key: 'pickup_address', need: 'must' },
      { key: 'pan', need: 'must', note: 'Secondary source' },
      { key: 'tan', need: 'if', note: 'Where it applies' },
      { key: 'cancelled_cheque', need: 'if', note: 'If asked' },
      ...brandPapers('if', 'If asked'),
    ],
    feeNotes:
      'The sign-up page says "0% Commission*" and does not explain the star. Logistics, payment collection and packaging charges may apply (secondary source).',
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://setu.snapdeal.com/',
    panelUrl: null,
    feeSourceUrl: 'https://setu.snapdeal.com/',
    docsSourceUrl: 'https://unicommerce.com/blog/how-to-sell-on-snapdeal-guide/',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'myntra',
    name: 'Myntra',
    category: 'fashion',
    needsApproval: true,
    modes: ['file'],
    capabilities: ['createListing', 'updateStock', 'pullOrders'],
    apiNote:
      "Myntra has a partner API, given through the account manager after approval. Its listing API takes Myntra's own file format.",
    requirements: [
      { key: 'pan_card', need: 'must' },
      { key: 'gst_certificate', need: 'must' },
      { key: 'cancelled_cheque', need: 'must' },
      { key: 'signature', need: 'must' },
      ...brandPapers('must', '', "A NOC on the brand owner's letterhead is also accepted"),
    ],
    feeNotes:
      "By agreement. Myntra asks no onboarding fee or deposit, but takes a one-time 'growth enablement charge' from a new seller's payouts and gives it back as ad credits; the amount is in its agreement. New Indian D2C brands can apply for a 0% commission programme (Rising Stars, announced January 2026).",
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: { titleMax: 100 },
    imageRules: { minPhotos: 4, minPx: 1080, aspect: '3:4' },
    dispatchSlaHours: 48,
    signupUrl: 'https://partners.myntrainfo.com',
    panelUrl: 'https://partners.myntrainfo.com',
    feeSourceUrl: 'https://partners.myntrainfo.com',
    docsSourceUrl: 'https://partners.myntrainfo.com',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'ajio',
    name: 'AJIO',
    category: 'fashion',
    needsApproval: true,
    modes: ['file'],
    capabilities: ['updateStock', 'pullOrders'],
    apiNote:
      'The account manager switches on API access for orders and stock. Listings are made by hand (secondary source).',
    requirements: [
      { key: 'gstin', need: 'must', note: 'Regular GSTIN only, not composition' },
      { key: 'pan_card', need: 'must' },
      { key: 'bank', need: 'must' },
      { key: 'address_proof', need: 'must' },
      { key: 'cancelled_cheque', need: 'must' },
      ...brandPapers('must'),
      { key: 'cin', need: 'if', note: 'For companies' },
      { key: 'tan', need: 'if', note: 'Where it applies' },
    ],
    feeNotes:
      'By agreement when you register: it depends on category and brand. Shipping by number, volume and distance. GST is extra.',
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: { titleMax: 100 },
    imageRules: { minPhotos: 4, minPx: 1000, aspect: '3:4' },
    dispatchSlaHours: 48,
    signupUrl: 'https://seller.ajio.com/ajiocommerce/',
    panelUrl: 'https://seller.ajio.com/ajiocommerce/',
    feeSourceUrl: 'https://seller.ajio.com/ajiocommerce/faq/',
    docsSourceUrl: 'https://seller.ajio.com/ajiocommerce/faq/',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'nykaa',
    name: 'Nykaa',
    category: 'fashion',
    needsApproval: true,
    modes: ['file'],
    capabilities: ['updateStock', 'pullOrders'],
    apiNote:
      "Nykaa's team gives the API login for orders and stock. New listings use Nykaa's Excel templates (secondary source). Nykaa Fashion has its own sign-up: https://www.nykaafashion.com/cp/sellonnykaa",
    requirements: [
      { key: 'gst_certificate', need: 'must', note: 'This list is from secondary sources' },
      { key: 'pan_card', need: 'must' },
      { key: 'cancelled_cheque', need: 'must' },
      { key: 'address_proof', need: 'must' },
      { key: 'signature', need: 'must', note: 'With stamp' },
      ...brandPapers('must'),
      { key: 'legal_metrology', need: 'must' },
      { key: 'manufacturing_licence', need: 'if', note: 'For cosmetics' },
      { key: 'fssai', need: 'if', note: 'For products that are eaten' },
      {
        key: 'iec',
        need: 'if',
        note: "For imported products, not confirmed for Nykaa; imported cosmetics also need the import registration certificate, Form COS-2, which Nykaa's list still calls Form 43",
      },
    ],
    feeNotes: 'By agreement. Third-party guides say 15% to 30%; no official rate card was found.',
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: { titleMax: 120 },
    imageRules: { minPhotos: 3 },
    dispatchSlaHours: 48,
    signupUrl: 'https://www.nykaa.com/sellonnykaa/lp',
    panelUrl: 'https://seller.nykaa.com/login',
    feeSourceUrl: 'https://unicommerce.com/blog/how-to-sell-on-nykaa/',
    docsSourceUrl: 'https://unicommerce.com/blog/how-to-sell-on-nykaa/',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'blinkit',
    name: 'Blinkit',
    category: 'quick',
    needsApproval: true,
    modes: ['file', 'manual'],
    capabilities: [],
    apiNote:
      "Listing is by hand in Blinkit's Seller Hub. An API exists only for purchase orders of chosen vendors (secondary source).",
    requirements: [
      { key: 'gst_certificate', need: 'must' },
      { key: 'bank', need: 'must' },
      { key: 'signature', need: 'must' },
      { key: 'logo', need: 'must' },
      { key: 'barcode', need: 'must' },
      ...brandPapers('if', 'For a brand'),
      { key: 'fssai', need: 'if', note: 'For food' },
      { key: 'pan_card', need: 'if', note: 'Secondary source' },
      { key: 'cancelled_cheque', need: 'if', note: 'Secondary source' },
    ],
    feeNotes:
      'Registration is free, but Blinkit charges a Product ID activation fee for each product you activate; it comes back as credit for Blinkit ads (secondary sources say about ₹25,000 per product and area). Then: commission by category (about 2% to 18%), about ₹5 per unit to bring stock in, storage per unit per day, a fulfilment fee per order, and fees for customer returns and for taking stock back. The amounts are from secondary sources; the exact ones show after login.',
    feeRules: [{ kind: 'fixed', value: 500, note: `Bringing stock in, per unit. ${CHECK}` }],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://seller.blinkit.com',
    panelUrl: 'https://seller.blinkit.com',
    feeSourceUrl: 'https://seller.blinkit.com/fees-commission',
    docsSourceUrl: 'https://seller.blinkit.com/faq',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'zepto',
    name: 'Zepto',
    category: 'quick',
    needsApproval: true,
    modes: ['manual'],
    capabilities: [],
    apiNote: 'An API exists only for purchase orders of approved vendors (secondary source).',
    requirements: [
      { key: 'pan_card', need: 'must' },
      { key: 'gst_certificate', need: 'must' },
      { key: 'cancelled_cheque', need: 'must' },
      { key: 'signature', need: 'must' },
      ...brandPapers('must', '', 'A NOC is also accepted'),
      { key: 'fssai', need: 'if', note: 'For food; secondary source' },
    ],
    feeNotes: 'By agreement. No official rate card was found.',
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://brands-onboarding.zepto.co.in',
    panelUrl: null,
    feeSourceUrl: null,
    docsSourceUrl: 'https://brands.zepto.co.in',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'instamart',
    name: 'Swiggy Instamart',
    category: 'quick',
    needsApproval: true,
    modes: ['manual'],
    capabilities: [],
    apiNote: 'An API exists only for purchase orders of approved vendors (secondary source).',
    requirements: [
      {
        key: 'gst_certificate',
        need: 'must',
        note: "This list is from secondary sources; Swiggy's page names no papers",
      },
      { key: 'pan_card', need: 'must' },
      { key: 'cancelled_cheque', need: 'must' },
      ...brandPapers('must'),
      { key: 'fssai', need: 'if', note: 'For food' },
    ],
    feeNotes: 'By agreement. No official rate card was found.',
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://www.swiggy.com/instamart-partner',
    panelUrl: null,
    feeSourceUrl: null,
    docsSourceUrl: 'https://base.com/en-IN/blog/?p=24097',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'indiamart',
    name: 'IndiaMART',
    category: 'b2b',
    needsApproval: false,
    modes: ['manual', 'file'],
    capabilities: [],
    apiNote: 'Leads only: paid sellers can have their leads sent to a CRM. There is no API for products.',
    requirements: [
      { key: 'gstin', need: 'must', note: 'Asked on the form; the page does not say it is compulsory' },
      { key: 'gst_certificate', need: 'if', note: 'For paid plans' },
      { key: 'cancelled_cheque', need: 'if', note: 'For paid plans' },
    ],
    feeNotes:
      'Basic listing is free. Paid plans for one year, before tax (October 2026): Mini Dynamic Catalog ₹40,000, TrustSEAL Pro ₹60,000, Maximiser Pro ₹85,000.',
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://seller.indiamart.com',
    panelUrl: 'https://seller.indiamart.com',
    feeSourceUrl: 'https://help.indiamart.com/knowledge-base/paid-services-of-indiamart',
    docsSourceUrl: 'https://help.indiamart.com/knowledge-base/how-to-start-selling',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'etsy',
    name: 'Etsy',
    category: 'b2b',
    needsApproval: false,
    modes: ['api'],
    capabilities: [],
    apiNote:
      "Etsy's API is closed to new apps that serve many sellers; a seller can only make an app for their own shop.",
    requirements: [
      { key: 'gstin', need: 'must', note: 'Regular and active' },
      { key: 'pan', need: 'must', note: 'Your personal PAN, also for a business' },
      { key: 'payoneer', need: 'must' },
    ],
    feeNotes:
      "$10 once to open a shop, $0.20 per listing for 4 months, 6.5% transaction fee, 5% + ₹25 per order for payments, 0.05% regulatory fee. Orders that come from Etsy's own ads elsewhere cost 15% more (12% for shops over $10,000 a year); smaller shops can switch this off. 2.5% if Etsy has to convert the currency. New shops in India can sell only outside India.",
    feeRules: [{ kind: 'referral', value: 6.5, note: `Transaction fee. ${CHECK}` }],
    gstOnFeesPct: 0,
    listingRules: { titleMax: 140, hsnRequired: false, gstRequired: false },
    imageRules: { maxPhotos: 20, minPx: 2000 },
    dispatchSlaHours: 48,
    signupUrl: 'https://www.etsy.com/sell',
    panelUrl: null,
    feeSourceUrl: 'https://help.etsy.com/hc/en-us/articles/115014483627',
    docsSourceUrl: 'https://help.etsy.com/hc/en-us/articles/6742925359255',
    lastVerifiedAt: '2026-12-29',
  },
  {
    id: 'ondc',
    name: 'ONDC (through a seller app)',
    category: 'network',
    needsApproval: false,
    modes: ['ondc'],
    capabilities: [],
    apiNote:
      'You join through a seller app such as Mystore, Zoho Vikra or Fynd; each has its own sign-up. Mystore also asks for Aadhaar: give it to Mystore directly, not to Artha.',
    requirements: [
      { key: 'pan', need: 'must' },
      { key: 'bank', need: 'must' },
      { key: 'gstin', need: 'if', note: 'Where it applies; Zoho Vikra and Fynd ask for it' },
      { key: 'gst_certificate', need: 'if', note: 'Zoho Vikra' },
      { key: 'address_proof', need: 'if', note: 'Zoho Vikra' },
      { key: 'cancelled_cheque', need: 'if', note: 'Zoho Vikra' },
      { key: 'business_proof', need: 'if', note: 'Zoho Vikra: Shop and Establishment certificate' },
      { key: 'signature', need: 'if', note: 'Fynd' },
      { key: 'logo', need: 'if', note: 'Fynd' },
      { key: 'fssai', need: 'if', note: 'For food' },
    ],
    feeNotes: "The seller app sets its own fee (Fynd advertises 3%), plus the buyer app's fee and delivery.",
    feeRules: [],
    gstOnFeesPct: 18,
    listingRules: {},
    imageRules: {},
    dispatchSlaHours: 48,
    signupUrl: 'https://www.mystore.in/en/seller/register',
    panelUrl: null,
    feeSourceUrl: 'https://fynd.com/ondc-seller-app',
    docsSourceUrl: 'https://www.zoho.com/commerce/help/vikra-seller/',
    lastVerifiedAt: '2026-12-29',
  },
];
