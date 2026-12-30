import sharp from 'sharp';
import { cleanPhoto, measurePhoto, photoFormat } from './photo-measure';

type Colour = { r: number; g: number; b: number; alpha?: number };
const WHITE: Colour = { r: 255, g: 255, b: 255 };
const RED: Colour = { r: 200, g: 0, b: 0 };

/** A canvas of one colour with a rectangle of another colour on it. */
async function picture(
  width: number,
  height: number,
  back: Colour,
  box?: { colour: Colour; left: number; top: number; width: number; height: number },
) {
  const image = sharp({ create: { width, height, channels: back.alpha === undefined ? 3 : 4, background: back } });
  if (!box) return image.png().toBuffer();
  const input = await sharp({ create: { width: box.width, height: box.height, channels: 3, background: box.colour } })
    .png()
    .toBuffer();
  return image
    .composite([{ input, left: box.left, top: box.top }])
    .png()
    .toBuffer();
}

describe('Measuring a product photo', () => {
  it('counts how much of the border is white, and not what is inside it', async () => {
    const product = { colour: RED, left: 100, top: 100, width: 800, height: 1000 };
    expect(await measurePhoto(await picture(1000, 1200, WHITE, product))).toMatchObject({
      width: 1000,
      height: 1200,
      format: 'png',
      whitePct: 100,
    });
    expect((await measurePhoto(await picture(1000, 1000, RED))).whitePct).toBe(0);
    // The whole left half is red: so is half of the border.
    const half = await picture(1000, 1000, WHITE, { colour: RED, left: 0, top: 0, width: 500, height: 1000 });
    expect((await measurePhoto(half)).whitePct).toBe(50);
  });

  it('counts 240 as white, 239 as not, and transparent as white', async () => {
    const grey = (v: number) => ({ r: v, g: v, b: v });
    expect((await measurePhoto(await picture(300, 300, grey(240)))).whitePct).toBe(100);
    expect((await measurePhoto(await picture(300, 300, grey(239)))).whitePct).toBe(0);
    expect((await measurePhoto(await picture(300, 300, { ...RED, alpha: 0 }))).whitePct).toBe(100);
    const blackAndWhite = await sharp(await picture(300, 300, WHITE))
      .greyscale()
      .toColourspace('b-w')
      .jpeg()
      .toBuffer();
    expect(await measurePhoto(blackAndWhite)).toMatchObject({ format: 'jpeg', whitePct: 100 });
  });

  it('measures a photo taken sideways as it is seen', async () => {
    const sideways = await sharp(await picture(400, 200, WHITE))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect(await measurePhoto(sideways)).toMatchObject({ width: 200, height: 400 });
  });

  it('gives the same percent for a big photo as for a small one', async () => {
    const box = { colour: RED, left: 0, top: 0, width: 1500, height: 3000 };
    expect((await measurePhoto(await picture(3000, 3000, WHITE, box))).whitePct).toBeCloseTo(50, 0);
  });

  it('refuses what is not a photo, is damaged, or would unpack to more than 50 megapixels', async () => {
    const png = await picture(50, 50, RED);
    await expect(measurePhoto(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).rejects.toThrow('Not a JPEG');
    await expect(measurePhoto(png.subarray(0, 60))).rejects.toThrow();
    await expect(cleanPhoto(Buffer.concat([png.subarray(0, 8), Buffer.alloc(200)]), 'png')).rejects.toThrow();
    const huge = await picture(8000, 6400, WHITE); // 51 megapixels in a few kilobytes
    await expect(measurePhoto(huge)).rejects.toThrow();
    await expect(cleanPhoto(huge, 'png')).rejects.toThrow();
  });

  it('takes the place and the camera out of a photo, and turns it upright', async () => {
    const photo = await sharp(await picture(400, 200, RED))
      .withExif({ IFD0: { Make: 'SecretPhone' }, IFD3: { GPSLatitude: '23/1 1/1 0/1' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect([photo.includes('Exif'), photo.includes('SecretPhone')]).toEqual([true, true]);
    const clean = await cleanPhoto(photo, 'jpeg');
    expect([clean.includes('Exif'), clean.includes('SecretPhone')]).toEqual([false, false]);
    expect(photoFormat(clean)).toBe('jpeg');
    expect(await sharp(clean).metadata()).toMatchObject({ width: 200, height: 400 });
    expect(photoFormat(await cleanPhoto(await sharp(photo).webp().toBuffer(), 'webp'))).toBe('webp');
  });
});
