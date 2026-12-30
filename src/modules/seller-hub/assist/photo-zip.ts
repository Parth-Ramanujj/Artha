import { once } from 'node:events';
import type { Writable } from 'node:stream';
import { ZipArchive } from 'archiver';
import sharp from 'sharp';
import { limiter } from '../../../common/utils/limiter';
import type { ImageRules } from '../seller-rules';
import { aspectParts } from './photo-check';

const QUALITIES = [90, 80, 70, 60, 50, 40];
const LONGEST_SIDE = 5000;
/** For all zips together, so several downloads at once do not take the whole server. */
const twoPictures = limiter(2, Infinity);

export interface ZipPhoto {
  /** Name in the zip. */
  name: string;
  key: string | null;
  /** Why it is not in the zip. */
  skip?: string;
}

type Size = { width: number; height: number };

/** The smallest canvas of the asked shape that holds the whole photo and has no side under the smallest size. */
export function canvasFor({ width, height }: Size, { aspect, minPx }: Pick<ImageRules, 'aspect' | 'minPx'>): Size {
  if (!aspect) {
    const short = Math.min(width, height);
    const grow = (side: number) => (short >= minPx ? side : Math.ceil((side * minPx) / short));
    return { width: grow(width), height: grow(height) };
  }
  const [w, h] = aspectParts(aspect);
  const unit = Math.ceil(Math.max(width / w, height / h, minPx / Math.min(w, h)));
  return { width: unit * w, height: unit * h };
}

/**
 * The whole photo on a white canvas, as a JPEG the marketplace takes: never cropped, never enlarged. Quality goes
 * down first, then the size. null: it cannot be small enough.
 */
export async function fitForMarketplace(
  input: Buffer,
  rules: Pick<ImageRules, 'aspect' | 'minPx' | 'maxKb'>,
): Promise<Buffer | null> {
  const source = sharp(input, { failOn: 'none' });
  const meta = await source.metadata();
  // A phone stores a photo on its side with a note to turn it.
  const [width, height] = (meta.orientation ?? 1) >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
  let shortest = Infinity;
  for (let scale = Math.min(1, LONGEST_SIDE / Math.max(width, height)); ; scale *= 0.8) {
    const photo = { width: Math.ceil(width * scale), height: Math.ceil(height * scale) };
    const canvas = canvasFor(photo, rules);
    if (Math.min(canvas.width, canvas.height) >= shortest) return null; // the smallest size is reached
    shortest = Math.min(canvas.width, canvas.height);
    const left = Math.floor((canvas.width - photo.width) / 2);
    const top = Math.floor((canvas.height - photo.height) / 2);
    const padded = source
      .clone()
      .rotate()
      .resize(photo.width, photo.height, { fit: 'fill' })
      .flatten({ background: '#ffffff' })
      .extend({
        left,
        right: canvas.width - photo.width - left,
        top,
        bottom: canvas.height - photo.height - top,
        background: '#ffffff',
      });
    for (const quality of QUALITIES) {
      const jpeg = await padded.clone().jpeg({ quality }).toBuffer();
      if (jpeg.length <= rules.maxKb * 1024) return jpeg;
    }
  }
}

/** Writes the zip one photo at a time; what could not go in is listed in skipped.txt. Stops when `out` closes. */
export async function writePhotoZip(
  photos: ZipPhoto[],
  rules: ImageRules,
  read: (key: string) => Promise<Buffer>,
  out: Writable,
): Promise<void> {
  const zip = new ZipArchive({ store: true }); // a JPEG does not get smaller
  const closed = new AbortController();
  out.once('close', () => {
    closed.abort();
    zip.abort();
  });
  zip.on('error', () => out.destroy());
  zip.pipe(out);
  const add = async (data: Buffer | string, name: string) => {
    const written = once(zip, 'entry', { signal: closed.signal });
    zip.append(data, { name });
    await written;
  };

  const skipped: string[] = [];
  try {
    for (const { name, key, skip } of photos) {
      if (closed.signal.aborted) return;
      if (skip || !key) {
        skipped.push(`${name}: ${skip}`);
        continue;
      }
      const jpeg = await twoPictures(async () => fitForMarketplace(await read(key), rules)).catch(() => undefined);
      if (jpeg) await add(jpeg, name);
      else if (jpeg === null) skipped.push(`${name}: the photo cannot be made smaller than ${rules.maxKb} KB.`);
      else skipped.push(`${name}: the photo could not be read. Upload it again.`);
    }
    if (skipped.length) await add(skipped.join('\r\n'), 'skipped.txt');
    await zip.finalize();
  } catch (err) {
    if (!closed.signal.aborted) throw err; // the browser gave up: nobody to tell
  }
}
