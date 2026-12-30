import type { ProductImage } from '../entities/seller-product.entity';
import type { Aspect, ImageRules } from '../seller-rules';

const ASPECT_TOLERANCE = 0.02;
const WHITE_PCT = 90;

/** true: fits the marketplace. A photo that is not sent is not a problem. */
export interface PhotoCheck {
  /** The marketplace takes only the first `maxPhotos`. */
  sent: boolean;
  minPx: boolean;
  maxKb: boolean;
  aspect: boolean;
  whiteBackground: boolean;
}

export const aspectParts = (aspect: Aspect): [number, number] => aspect.split(':').map(Number) as [number, number];

const hasAspect = (width: number, height: number, aspect: Aspect | null): boolean => {
  if (!aspect) return true;
  const [w, h] = aspectParts(aspect);
  return Math.abs(width * h - height * w) <= ASPECT_TOLERANCE * height * w; // no division: exactly 2% off still fits
};

/** One product's photos against one marketplace, from the numbers measured when they were added. */
export function checkPhotos(
  images: ProductImage[],
  rules: ImageRules,
): { photos: PhotoCheck[]; tooFew: boolean; ok: boolean } {
  const photos = images.map((image, i) => ({
    sent: i < rules.maxPhotos,
    minPx: Math.min(image.width, image.height) >= rules.minPx,
    maxKb: image.bytes <= rules.maxKb * 1024,
    aspect: hasAspect(image.width, image.height, rules.aspect),
    whiteBackground: i > 0 || !rules.whiteMain || image.whitePct >= WHITE_PCT,
  }));
  const tooFew = images.length < rules.minPhotos;
  const fits = (p: PhotoCheck) => !p.sent || (p.minPx && p.maxKb && p.aspect && p.whiteBackground);
  return { photos, tooFew, ok: !tooFew && photos.every(fits) };
}
