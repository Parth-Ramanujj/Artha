import type { ProductImage } from '../entities/seller-product.entity';
import { DEFAULT_IMAGE_RULES } from '../seller-rules';
import { checkPhotos } from './photo-check';

const photo = (changes: Partial<ProductImage> = {}): ProductImage => ({
  id: 'i',
  key: 'k',
  url: null,
  width: 1080,
  height: 1440,
  bytes: 200_000,
  format: 'jpeg',
  whitePct: 0,
  alt: null,
  ...changes,
});
const myntra = { ...DEFAULT_IMAGE_RULES, minPhotos: 4, minPx: 1080, aspect: '3:4' as const };
const four = (first: Partial<ProductImage>) => [photo(first), photo(), photo(), photo()];

describe('checkPhotos', () => {
  it('flags a photo that is not 3:4 for Myntra, with 2% of room', () => {
    expect(checkPhotos(four({}), myntra)).toMatchObject({ ok: true, tooFew: false });
    expect(checkPhotos(four({ width: 1440 }), myntra)).toMatchObject({
      ok: false,
      photos: [{ aspect: false }, {}, {}, {}],
    });
    const square = (width: number) =>
      checkPhotos([photo({ width, height: 1000 })], { ...DEFAULT_IMAGE_RULES, aspect: '1:1' }).ok;
    expect([square(1020), square(980), square(1021), square(979)]).toEqual([true, true, false, false]);
  });

  it('checks the shorter side, the size in KB and the number of photos', () => {
    const one = (changes: Partial<ProductImage>) => checkPhotos([photo(changes)], DEFAULT_IMAGE_RULES).photos[0];
    expect([one({ width: 500 }).minPx, one({ width: 499 }).minPx]).toEqual([true, false]);
    expect([one({ bytes: 10_240 * 1024 }).maxKb, one({ bytes: 10_240 * 1024 + 1 }).maxKb]).toEqual([true, false]);
    expect(checkPhotos([photo()], myntra)).toMatchObject({ tooFew: true, ok: false });
    expect(checkPhotos([], DEFAULT_IMAGE_RULES)).toEqual({ photos: [], tooFew: true, ok: false });
  });

  it('wants a white border of 90% on the main photo only', () => {
    const amazon = { ...DEFAULT_IMAGE_RULES, whiteMain: true };
    expect(checkPhotos([photo({ whitePct: 90 }), photo()], amazon).ok).toBe(true);
    expect(checkPhotos([photo({ whitePct: 89.9 }), photo()], amazon).photos.map(p => p.whiteBackground)).toEqual([
      false,
      true,
    ]);
  });

  it('does not hold a photo against the product when the marketplace never gets it', () => {
    const check = checkPhotos([photo(), photo({ width: 10 })], { ...DEFAULT_IMAGE_RULES, maxPhotos: 1 });
    expect(check).toMatchObject({ ok: true, photos: [{ sent: true }, { sent: false, minPx: false }] });
  });
});
