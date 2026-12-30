/** What a marketplace accepts and what it charges: rows the super admin edits, never code. */

export const ZONES = ['local', 'regional', 'national'] as const;
/** local: same city. regional: same state. national: the rest of India. */
export type Zone = (typeof ZONES)[number];

/** The limits of one listing. A marketplace stores only what differs from DEFAULT_LISTING_RULES. */
export interface ListingRules {
  titleMax: number;
  descriptionMax: number;
  bulletsMax: number;
  hsnRequired: boolean;
  gstRequired: boolean;
  weightRequired: boolean;
  eanRequired: boolean;
  /** Matched as whole words, in any case. */
  bannedWords: string[];
}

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

export const ASPECTS = ['1:1', '3:4', '4:5', '2:3', '4:3'] as const;
export type Aspect = (typeof ASPECTS)[number];

/** The limits of a listing's photos. A marketplace stores only what differs from DEFAULT_IMAGE_RULES. */
export interface ImageRules {
  minPhotos: number;
  maxPhotos: number;
  /** The shorter side must be at least this long. */
  minPx: number;
  maxKb: number;
  /** Width to height; null: any. */
  aspect: Aspect | null;
  /** The first photo needs a white background. */
  whiteMain: boolean;
}

export const DEFAULT_IMAGE_RULES: ImageRules = {
  minPhotos: 1,
  maxPhotos: 8,
  minPx: 500,
  maxKb: 10_240,
  aspect: null,
  whiteMain: false,
};

export const listingRulesOf = (platform: { listingRules: Partial<ListingRules> | null }): ListingRules => ({
  ...DEFAULT_LISTING_RULES,
  ...platform.listingRules,
});
export const imageRulesOf = (platform: { imageRules: Partial<ImageRules> | null }): ImageRules => ({
  ...DEFAULT_IMAGE_RULES,
  ...platform.imageRules,
});

/** `referral` and `collection` are a percentage of the price with GST; the others are rupees, stored in paise. */
export const FEE_KINDS = ['referral', 'fixed', 'closing', 'shipping', 'collection', 'setup', 'listing'] as const;
export type FeeKind = (typeof FEE_KINDS)[number];
export const isPercentFee = (kind: FeeKind): boolean => kind === 'referral' || kind === 'collection';

/** One line of a marketplace's price list. A limit left out does not limit. */
export interface FeeRule {
  kind: FeeKind;
  /** Percent (2.5 = 2.5%) for `referral` and `collection`; paise for the others. */
  value: number;
  /** minPaise ≤ price < maxPaise */
  minPaise?: number | null;
  maxPaise?: number | null;
  /** The seller's own category, compared without case. */
  category?: string | null;
  /** minGrams ≤ weight < maxGrams */
  minGrams?: number | null;
  maxGrams?: number | null;
  zone?: Zone | null;
  note?: string | null;
}
