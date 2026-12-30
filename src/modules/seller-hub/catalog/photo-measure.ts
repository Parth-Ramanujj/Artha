import sharp from 'sharp';

/** More than any phone takes, and little enough to unpack. */
const MAX_PIXELS = 50_000_000;
const OPTIONS = { limitInputPixels: MAX_PIXELS, failOn: 'error' } as const;

export type PhotoFormat = 'jpeg' | 'png' | 'webp';

export interface PhotoFacts {
  width: number;
  height: number;
  bytes: number;
  format: PhotoFormat;
  /** Percent of the border that is white or nearly white. */
  whitePct: number;
}

/** By the first bytes, not the name: nothing else may reach the decoder. */
export function photoFormat(data: Buffer): PhotoFormat | null {
  const head = data.toString('latin1', 0, 12);
  if (head.startsWith('\xff\xd8\xff')) return 'jpeg';
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'png';
  return /^RIFF[^]{4}WEBP/.test(head) ? 'webp' : null;
}

/** The size as it is seen, and how white the outer 5% is. Throws when it is not a photo that can be read. */
export async function measurePhoto(data: Buffer): Promise<PhotoFacts> {
  const format = photoFormat(data);
  if (!format) throw new Error('Not a JPEG, PNG or WebP photo');
  const { autoOrient } = await sharp(data, OPTIONS).metadata();
  // A smaller copy is enough to count on, and keeps a big photo out of the memory.
  const { data: pixels, info } = await sharp(data, OPTIONS)
    .autoOrient()
    .resize(1000, 1000, { fit: 'inside', withoutEnlargement: true, kernel: 'nearest' })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const sideX = Math.max(1, Math.round(width * 0.05));
  const sideY = Math.max(1, Math.round(height * 0.05));
  let border = 0;
  let white = 0;
  for (let y = 0; y < height; y++) {
    const edge = y < sideY || y >= height - sideY;
    for (let x = 0; x < width; x++) {
      if (!edge && x === sideX) x = Math.max(x, width - sideX); // over the middle
      const at = (y * width + x) * channels;
      border++;
      if (pixels[at] >= 240 && pixels[at + 1] >= 240 && pixels[at + 2] >= 240) white++;
    }
  }
  return {
    width: autoOrient.width,
    height: autoOrient.height,
    bytes: data.length,
    format,
    whitePct: Math.floor((white / border) * 1000) / 10,
  };
}

/** The same photo upright and without the data a phone hides in it, such as the place where it was taken. */
export function cleanPhoto(data: Buffer, format: PhotoFormat): Promise<Buffer> {
  const image = sharp(data, OPTIONS).autoOrient();
  if (format === 'png') return image.png().toBuffer();
  return (format === 'webp' ? image.webp({ quality: 90 }) : image.jpeg({ quality: 92 })).toBuffer();
}
