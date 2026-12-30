import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import { SellerListing, SellerMapping, type MappingColumn } from '../entities/seller-listing.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerProduct } from '../entities/seller-product.entity';
import { logSellerChange } from '../seller-change-log';
import { imageRulesOf } from '../seller-rules';
import { guessField, LISTING_FIELDS, looksRequired, standardFields } from './listing-fields';
import { MAX_COLUMNS, type SaveMappingDto } from './listings.dto';
import { headingKey, readHeadings } from './own-file';

/** How the catalog of a business becomes the file of each marketplace. */
@Injectable()
export class SellerMappingsService {
  constructor(
    @InjectRepository(SellerMapping, 'data') private readonly mappings: Repository<SellerMapping>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    @InjectRepository(SellerListing, 'data') private readonly listings: Repository<SellerListing>,
    @InjectRepository(SellerProduct, 'data') private readonly products: Repository<SellerProduct>,
    private readonly audit: AuditService,
  ) {}

  /** A hidden marketplace still works for a business that has listings there. */
  async platform(businessId: string, platformId: string): Promise<SellerPlatform> {
    const row = await this.platforms.findOneBy({ id: platformId });
    if (!row || (!row.isActive && !(await this.listings.existsBy({ businessId, platformId }))))
      throw new NotFoundException('Marketplace not found');
    return row;
  }

  of(businessId: string, platformId: string): Promise<SellerMapping | null> {
    return this.mappings.findOneBy({ businessId, platformId });
  }

  async get(businessId: string, platformId: string) {
    const platform = await this.platform(businessId, platformId);
    const [saved, categories] = await Promise.all([
      this.of(businessId, platformId),
      this.products
        .createQueryBuilder('p')
        .select('p.category', 'category')
        .distinct(true)
        .where({ businessId, status: 'active' })
        .andWhere('p.category IS NOT NULL')
        .orderBy('p.category')
        .getRawMany<{ category: string }>(),
    ]);
    const field = ({ key, label }: { key: string; label: string }) => ({ key, label });
    return {
      categories: saved?.categories ?? {},
      columns: saved?.columns ?? [],
      sheetName: saved?.sheetName ?? null,
      headerRow: saved?.headerRow ?? null,
      /** What the file has as long as `columns` is empty. */
      standardColumns: standardFields(imageRulesOf(platform).maxPhotos).map(field),
      fields: LISTING_FIELDS.map(field),
      ownCategories: categories.map(c => c.category),
    };
  }

  async save(businessId: string, platformId: string, dto: SaveMappingDto) {
    await this.platform(businessId, platformId);
    const before = await this.of(businessId, platformId);
    const filled = (words: Record<string, string>) =>
      Object.fromEntries<string>(
        Object.entries(words)
          .map(([own, theirs]) => [own.trim(), theirs.trim()] as const)
          .filter(([own, theirs]) => own && theirs),
      );
    const columns = dto.columns.map((c): MappingColumn => ({
      name: c.name.trim(),
      field: c.field,
      fixed: c.fixed?.trim() || null,
      required: c.required,
      values: filled(c.values),
    }));
    const after = {
      categories: filled(dto.categories),
      columns,
      sheetName: columns.length ? dto.sheetName || null : null,
      headerRow: columns.length ? (dto.headerRow ?? null) : null,
    };
    await this.mappings
      .createQueryBuilder()
      .insert()
      .values({ businessId, platformId, ...after })
      .orUpdate(['categories', 'columns', 'sheetName', 'headerRow', 'updatedAt'], ['businessId', 'platformId'])
      .updateEntity(false)
      .execute();
    logSellerChange(this.audit, { record: 'mapping', businessId, id: platformId }, before, after);
    return this.get(businessId, platformId);
  }

  /** Reads the marketplace's own file and guesses its columns. Nothing is saved. */
  async template(businessId: string, platformId: string, fileName: string, buffer: Buffer) {
    await this.platform(businessId, platformId);
    const saved = await this.of(businessId, platformId);
    const known = new Map(saved?.columns.map(c => [headingKey(c.name), c]));
    const { sheetName, headerRow, headings } = await readHeadings(fileName, buffer);
    const all = headings.map(
      (name): MappingColumn =>
        // What the seller chose earlier for the same heading stays.
        known.get(headingKey(name)) ?? {
          name,
          field: guessField(name),
          fixed: null,
          required: looksRequired(name),
          values: {},
        },
    );
    const columns =
      all.length > MAX_COLUMNS ? all.filter(c => c.field || c.fixed || c.required).slice(0, MAX_COLUMNS) : all;
    return { sheetName, headerRow, columns, leftOut: all.length - columns.length };
  }
}
