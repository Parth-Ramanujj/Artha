import type { Writable } from 'node:stream';
import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createLogger } from '../../../common/services/logger.service';
import { StorageService } from '../../../common/storage/storage.service';
import { parseJson } from '../../sales-agent/sales-rules';
import { firstWorking } from '../../social-automation/social-ai-providers';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct, type ProductImage } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { inChunks } from '../in-chunks';
import { photoLink } from '../listings/validate';
import { imageRulesOf, listingRulesOf, type ImageRules } from '../seller-rules';
import { cleanDraft, type ListingDraft } from './clean';
import { DRAFT_SCHEMA, draftMessages, productFacts } from './draft-prompt';
import { assistStatus, draftProviders } from './llm-providers';
import { checkPhotos, type PhotoCheck } from './photo-check';
import { writePhotoZip, type ZipPhoto } from './photo-zip';
import type { DraftDto, PhotosQueryDto, PhotoState } from './seller-assist.dto';

export interface PhotoRow {
  productId: string;
  name: string;
  /** The first SKU: the photos in the zip have its name. */
  sku: string;
  state: PhotoState;
  tooFew: boolean;
  /** `stored`: in our storage, so it can go in the zip; `link` starts with /api then. */
  images: Array<Omit<ProductImage, 'key'> & { link: string | null; stored: boolean; check: PhotoCheck }>;
}

export interface PhotoPage {
  items: PhotoRow[];
  total: number;
  page: number;
  limit: number;
  /** Of all products that match the search. */
  counts: Record<PhotoState | 'all', number>;
  rules: ImageRules;
}

export interface PhotoZip {
  fileName: string;
  photos: ZipPhoto[];
  rules: ImageRules;
}

@Injectable()
export class SellerAssistService {
  private readonly logger = createLogger('SellerAssistService');

  constructor(
    @InjectRepository(SellerProduct, 'data') private readonly products: Repository<SellerProduct>,
    @InjectRepository(SellerSku, 'data') private readonly skus: Repository<SellerSku>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    private readonly catalog: SellerCatalogReader,
    private readonly storage: StorageService,
  ) {}

  /** A text for one product on one marketplace. Nothing is saved: the seller applies the parts they like. */
  async draft(businessId: string, dto: DraftDto): Promise<ListingDraft & { provider: string }> {
    const [platform, product, skus] = await Promise.all([
      this.platform(dto.platformId),
      this.products.findOneBy({ id: dto.productId, businessId }),
      this.skus.find({ where: { productId: dto.productId, businessId }, order: { sortOrder: 'ASC', sku: 'ASC' } }),
    ]);
    if (!product) throw new NotFoundException('Product not found');
    const status = assistStatus();
    if (!status.ready) throw new ServiceUnavailableException(status.message);

    const rules = listingRulesOf(platform);
    const notes = dto.notes?.trim() ?? '';
    const facts = productFacts(product, skus);
    const { value, provider } = await firstWorking(
      'AI draft',
      draftProviders(draftMessages(facts, platform.name, rules, dto.language, notes), DRAFT_SCHEMA, answer =>
        cleanDraft(parseJson(answer), rules, { brand: product.brand, facts: `${facts}\n${notes}` }),
      ),
      m => this.logger.warn(m),
    );
    return { ...value, provider };
  }

  /** Every product with its photos, checked against one marketplace. */
  async photos(businessId: string, query: PhotosQueryDto): Promise<PhotoPage> {
    const rules = imageRulesOf(await this.platform(query.platformId));
    const { page = 1, limit = 50, state } = query;
    const search = query.search?.trim().toLowerCase() ?? '';

    const rows = new Map<string, PhotoRow>();
    const found = new Set<string>();
    for (const { product, sku } of await this.catalog.all(businessId)) {
      if (!rows.has(product.id)) {
        const { photos, tooFew, ok } = checkPhotos(product.images, rules);
        rows.set(product.id, {
          productId: product.id,
          name: product.name,
          sku: sku.sku,
          state: product.images.length ? (ok ? 'ok' : 'problems') : 'none',
          tooFew,
          images: product.images.map((image, i) => {
            const { key, ...rest } = image;
            return { ...rest, link: photoLink(image, ''), stored: !!key, check: photos[i] };
          }),
        });
      }
      if (product.name.toLowerCase().includes(search) || sku.sku.toLowerCase().includes(search)) found.add(product.id);
    }
    const all = [...rows.values()].filter(r => found.has(r.productId));
    const counts = { all: all.length, ok: 0, problems: 0, none: 0 };
    for (const row of all) counts[row.state]++;
    const items = state ? all.filter(r => r.state === state) : all;
    return {
      items: items.slice((page - 1) * limit, page * limit),
      total: items.length,
      page,
      limit,
      counts,
      rules,
    };
  }

  /** What goes in the zip. Apart from writing it, so that a wrong request still gets a normal answer. */
  async photoZip(businessId: string, platformId: string, productIds: string[]): Promise<PhotoZip> {
    const platform = await this.platform(platformId);
    const rules = imageRulesOf(platform);
    const products = new Map(
      (await inChunks(productIds, id => this.products.findBy({ businessId, id }))).map(p => [p.id, p]),
    );
    if (products.size < productIds.length)
      throw new NotFoundException('One of these products does not exist any more. Reload the page and try again.');
    // While S3 is down the storage looks only in the local folder: every photo would seem lost.
    if (this.storage.isRemote && !this.storage.isS3Available())
      throw new ServiceUnavailableException('File storage is not reachable. Try again in a few minutes.');

    const firstSku = new Map<string, string>();
    const skus = await inChunks(productIds, productId =>
      this.skus.find({ where: { businessId, productId }, order: { sortOrder: 'ASC', sku: 'ASC' } }),
    );
    for (const s of skus) if (!firstSku.has(s.productId)) firstSku.set(s.productId, s.sku);

    const used = new Set<string>();
    const photos = productIds.flatMap(id => {
      const name = uniqueName(firstSku.get(id) ?? '', used);
      return products.get(id)!.images.map((image, i): ZipPhoto => {
        const skip =
          i >= rules.maxPhotos
            ? `${platform.name} takes only the first ${rules.maxPhotos} photos.`
            : image.key
              ? undefined
              : 'this photo is only a link. Upload the photo itself to get it here.';
        return { name: `${name}_${i + 1}.jpg`, key: image.key, skip };
      });
    });
    if (!photos.length) throw new BadRequestException('These products have no photos yet.');
    return { fileName: `${platform.id}-photos.zip`, photos, rules };
  }

  async writeZip({ photos, rules }: PhotoZip, out: Writable): Promise<void> {
    try {
      await writePhotoZip(photos, rules, key => this.storage.getFile(key), out);
    } catch (err) {
      this.logger.error('Photo zip failed', String(err));
      out.destroy(); // the headers are gone already: a broken download is all the browser can be told
    }
  }

  private async platform(id: string): Promise<SellerPlatform> {
    const platform = await this.platforms.findOneBy({ id, isActive: true });
    if (!platform) throw new NotFoundException('Marketplace not found');
    return platform;
  }
}

/** A SKU as a file name on any computer. Two SKUs that look the same afterwards still get two names. */
function uniqueName(sku: string, used: Set<string>): string {
  const safe = sku.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '') || 'product';
  let name = safe;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${safe}-${n}`;
  used.add(name.toLowerCase());
  return name;
}
