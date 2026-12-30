/** One photo of a product, as the API gives it. */
export interface Photo {
  id: string;
  /** The seller's own link; null: the photo itself is kept here. */
  url: string | null;
  /** Where to load it: an address of this server that starts with /api/, or the link. */
  src: string;
  width: number;
  height: number;
  bytes: number;
  format: string;
  whitePct: number;
  alt: string | null;
}

/** Only what the photos and the AI draft use of a product. */
export interface ProductTexts {
  id: string;
  name: string;
  images: Photo[];
  title: string | null;
  /** Separated by "|". */
  bullets: string | null;
  description: string | null;
  /** Separated by commas. */
  keywords: string | null;
  hsn: string | null;
}

export type PhotoState = 'ok' | 'problems' | 'none';

/** true: fits the marketplace. */
export interface PhotoCheck {
  /** false: after the most photos the marketplace takes. */
  sent: boolean;
  minPx: boolean;
  maxKb: boolean;
  aspect: boolean;
  whiteBackground: boolean;
}

export interface PhotoRow {
  productId: string;
  name: string;
  sku: string;
  state: PhotoState;
  tooFew: boolean;
  images: (Omit<Photo, 'src'> & { link: string | null; stored: boolean; check: PhotoCheck })[];
}
