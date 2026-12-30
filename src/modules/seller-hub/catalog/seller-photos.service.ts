import { randomBytes, randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { loadRemoteMediaBuffer } from '../../../common/media/load-remote-media';
import { createLogger } from '../../../common/services/logger.service';
import { StorageService } from '../../../common/storage/storage.service';
import { KeyedMutationQueue } from '../../../common/utils/keyed-mutation-queue';
import { limiter } from '../../../common/utils/limiter';
import { SellerProduct, type ProductImage } from '../entities/seller-product.entity';
import type { PhotoDto } from './catalog.dto';
import { SellerCatalogWriter } from './seller-catalog-writer.service';
import { cleanPhoto, measurePhoto, photoFormat, type PhotoFacts, type PhotoFormat } from './photo-measure';

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_PHOTOS = 20;
const EXTENSION: Record<PhotoFormat, string> = { jpeg: 'jpg', png: 'png', webp: 'webp' };
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
/** <businessId>_<random>.<ext>, the end of the storage key: enough to find the file, and nothing anybody can guess. */
const NAME = /^([0-9a-f-]{36})_[0-9a-f]{32}\.(jpg|png|webp)$/;
/** One photo unpacked at a time: a big one takes a lot of memory. */
const onePhoto = limiter(1, 50);
const UNREADABLE = 'This photo could not be read. Use a JPG, PNG or WebP photo of at most 50 megapixels.';

/** Where the photo is: on this server (without the host), or the seller's own link. */
export const photoUrl = ({ key, url }: Pick<ProductImage, 'key' | 'url'>): string =>
  key ? `/api/seller-media/${key.slice(key.lastIndexOf('/') + 1)}` : (url ?? '');

/** As the dashboard gets it. */
export const photoView = ({ key, ...image }: ProductImage) => ({ ...image, src: photoUrl({ key, url: image.url }) });

@Injectable()
export class SellerPhotosService {
  private readonly logger = createLogger('SellerPhotosService');
  /** Changes to the photos of one product, one after another: they share one column. */
  private readonly queue = new KeyedMutationQueue();

  constructor(
    @InjectRepository(SellerProduct, 'data') private readonly products: Repository<SellerProduct>,
    private readonly storage: StorageService,
    private readonly writer: SellerCatalogWriter,
  ) {}

  /** `by`: who; without it no version is kept, for the first photo of a product that was just copied. */
  async upload(businessId: string, productId: string, data: Buffer, by?: string) {
    await this.assertRoom(businessId, productId);
    const blocked = this.uploadBlockedReason();
    if (blocked) throw new ServiceUnavailableException(blocked);
    const format = photoFormat(data);
    if (!format) throw new BadRequestException('Upload a JPG, PNG or WebP photo.');
    const { photo, facts } = await onePhoto(async () => {
      try {
        const photo = await cleanPhoto(data, format);
        return { photo, facts: await measurePhoto(photo) };
      } catch {
        throw new BadRequestException(UNREADABLE);
      }
    });
    const name = `${businessId}_${randomBytes(16).toString('hex')}.${EXTENSION[format]}`;
    const key = `seller-media/${businessId}/${name}`;
    await this.storage.putFile(key, photo);
    try {
      return await this.add(businessId, productId, { key, url: null, ...facts }, by);
    } catch (err) {
      await this.storage.deleteFile(key).catch(e => this.warnNotDeleted(e));
      throw err;
    }
  }

  /** Only the link is kept, not a copy; the photo is read once, to know its size. */
  async addLink(businessId: string, productId: string, url: string, by?: string) {
    await this.assertRoom(businessId, productId);
    const data = await this.open(url);
    const facts = await onePhoto(() => measurePhoto(data)).catch(err => {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new BadRequestException(UNREADABLE);
    });
    return this.add(businessId, productId, { key: null, url, ...facts }, by);
  }

  /** For a link that stops working after some days, such as one of WhatsApp. */
  async addCopy(businessId: string, productId: string, url: string) {
    return this.upload(businessId, productId, await this.open(url));
  }

  /** A new order and new descriptions. It must name every photo, so that none disappears by mistake. */
  arrange(businessId: string, productId: string, wanted: PhotoDto[], by: string) {
    const edit = (images: ProductImage[]) => {
      const next = wanted.flatMap(({ id, alt }) => {
        const image = images.find(i => i.id === id);
        return image ? [{ ...image, alt: alt === undefined ? image.alt : alt?.trim() || null }] : [];
      });
      if (next.length !== images.length || next.length !== wanted.length)
        throw new BadRequestException('The photos of this product changed in the meantime. Reload the page.');
      return next;
    };
    return this.change(businessId, productId, edit, by);
  }

  remove(businessId: string, productId: string, imageId: string, by: string) {
    const edit = async (images: ProductImage[]) => {
      const image = images.find(i => i.id === imageId);
      if (!image) throw new NotFoundException('Photo not found');
      await this.deleteFiles([image]);
      return images.filter(i => i !== image);
    };
    return this.change(businessId, productId, edit, by);
  }

  /**
   * Back to the photos of a version, without those whose file is gone. `save` changes the rest of the product and
   * keeps the version; it runs once the files were found, so nothing is changed while the storage cannot be reached.
   */
  restore(businessId: string, productId: string, wanted: ProductImage[], save: (differs: boolean) => Promise<void>) {
    return this.change(businessId, productId, async now => {
      const images: ProductImage[] = [];
      for (const image of wanted) {
        const { key } = image;
        if (!key || now.some(i => i.key === key) || (await this.file(key.slice(key.lastIndexOf('/') + 1))))
          images.push(image);
      }
      await save(!sameImages(images, now));
      return images;
    });
  }

  async deleteFiles(images: ProductImage[]): Promise<void> {
    const keys = new Set(images.flatMap(i => (i.key ? [i.key] : [])));
    if (!keys.size) return;
    this.assertStorageReachable();
    for (const key of keys) await this.storage.deleteFile(key);
  }

  /** For the public address; null: there is no such photo. */
  async file(name: string): Promise<{ data: Buffer; mimeType: string } | null> {
    const parts = NAME.exec(name);
    if (!parts) return null;
    this.assertStorageReachable();
    try {
      return { data: await this.storage.getFile(`seller-media/${parts[1]}/${name}`), mimeType: MIME[parts[2]] };
    } catch (err) {
      const { code, name: kind } = err as { code?: string; name?: string };
      if (code === 'ENOENT' || kind === 'NoSuchKey') return null;
      throw err;
    }
  }

  uploadBlockedReason(): string | null {
    // The same rule as for papers (seller-documents.service.ts): a restart of the live server wipes its own folder.
    if (!this.storage.isS3Available() && !['development', 'test'].includes(process.env.NODE_ENV ?? ''))
      return 'This server has no permanent file storage yet. Add the photo by a link instead.';
    return null;
  }

  /** Reads only public addresses, for at most 30 seconds. */
  private async open(url: string): Promise<Buffer> {
    try {
      return (await loadRemoteMediaBuffer(url)).data;
    } catch {
      throw new BadRequestException(
        'No photo could be opened at this link. Open it in a private window: it must show only the photo.',
      );
    }
  }

  private add(
    businessId: string,
    productId: string,
    photo: PhotoFacts & Pick<ProductImage, 'key' | 'url'>,
    by?: string,
  ): Promise<ReturnType<typeof photoView>[]> {
    const edit = (images: ProductImage[]) => {
      assertRoomFor(images);
      return [...images, { id: randomUUID(), alt: null, ...photo }];
    };
    return this.change(businessId, productId, edit, by);
  }

  private async assertRoom(businessId: string, productId: string): Promise<void> {
    assertRoomFor((await this.findOwn(businessId, productId)).images);
  }

  private change(
    businessId: string,
    productId: string,
    edit: (images: ProductImage[]) => ProductImage[] | Promise<ProductImage[]>,
    by?: string,
  ): Promise<ReturnType<typeof photoView>[]> {
    return new Promise((resolve, reject) =>
      this.queue.enqueue(productId, async () => {
        try {
          const product = await this.findOwn(businessId, productId);
          const images = await edit(product.images);
          if (by !== undefined && !sameImages(images, product.images)) {
            const skus = (await this.writer.skusOf(businessId, [productId])).get(productId) ?? [];
            await this.writer.remember(businessId, [{ product, skus }], 'photos', by);
          }
          const { affected } = await this.products.update({ id: productId, businessId }, { images });
          if (!affected) throw new NotFoundException('Product not found'); // deleted meanwhile
          resolve(images.map(photoView));
        } catch (err) {
          reject(err as Error);
        }
      }),
    );
  }

  private async findOwn(businessId: string, id: string): Promise<SellerProduct> {
    const product = await this.products.findOneBy({ id, businessId });
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  /** While S3 is down the storage looks only in the local folder, and reports a delete there as done. */
  private assertStorageReachable(): void {
    if (this.storage.isRemote && !this.storage.isS3Available())
      throw new ServiceUnavailableException('File storage is not reachable. Try again in a few minutes.');
  }

  private warnNotDeleted(err: unknown): void {
    this.logger.warn('Could not delete a photo that was not saved', { error: String(err) });
  }
}

const sameImages = (a: ProductImage[], b: ProductImage[]) =>
  a.length === b.length && a.every((image, i) => image.id === b[i].id && image.alt === b[i].alt);

function assertRoomFor(images: ProductImage[]): void {
  if (images.length >= MAX_PHOTOS)
    throw new BadRequestException(`A product can have ${MAX_PHOTOS} photos. Delete one first.`);
}
