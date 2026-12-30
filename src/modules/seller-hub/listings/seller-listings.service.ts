import { setImmediate as nextTurn } from 'node:timers/promises';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { readTableFile, writeCsv, writeWorkbook, type Cell } from '../../../common/utils/workbook';
import { localDay } from '../../growth/growth-rules';
import { SellerCatalogReader, type CatalogItem } from '../catalog/seller-catalog-reader.service';
import { SellerListing, SellerMapping, type ListingStatus } from '../entities/seller-listing.entity';
import { SellerPlatform } from '../entities/seller-platform.entity';
import { SellerSettingsService } from '../pricing/seller-settings.service';
import type { ListingState, MatrixQueryDto, PreviewQueryDto, SaveListingDto, SaveStatusDto } from './listings.dto';
import { fillOwnFile } from './own-file';
import { readResults } from './result-file';
import { SellerMappingsService } from './seller-mappings.service';
import {
  cellsOf,
  checkListing,
  photoLink,
  photosOf,
  prepareMarket,
  type BannedFinder,
  type ListingCheck,
  type Market,
} from './validate';

const PAGE_SIZE = 50;
const MAX_SKUS = 20_000;
const MAX_REASON = 500;
/** Rows in one statement. */
const CHUNK = 400;
/** Of a long list in an answer. */
const MAX_SHOWN = 100;

export interface SellerFile {
  buffer: Buffer;
  /** Plain letters only: it goes in a header. */
  name: string;
  mimeType: string;
}
const MIME = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
};

type Values = Partial<SellerListing> & { skuId: string };
interface Checked {
  item: CatalogItem;
  listing: SellerListing | null;
  check: ListingCheck;
  state: ListingState;
}

/** Without an upload file of its own, a marketplace gets a sheet to type in by hand (or an ONDC app or API does it). */
const isTypedByHand = (platform: Pick<SellerPlatform, 'modes'>) => !platform.modes.includes('file');

const stateOf = (status: ListingStatus | undefined, check: ListingCheck): ListingState =>
  status && status !== 'draft' ? status : check.problems.length ? 'problems' : 'ready';

const noCounts = (): Record<ListingState, number> => ({ ready: 0, problems: 0, submitted: 0, live: 0, rejected: 0 });

/** `search` is in lower case. */
const isFound = ({ sku, product }: CatalogItem, search: string) =>
  [sku.sku, product.name, product.title, product.brand].some(t => t?.toLowerCase().includes(search));

@Injectable()
export class SellerListingsService {
  constructor(
    @InjectRepository(SellerListing, 'data') private readonly listings: Repository<SellerListing>,
    @InjectRepository(SellerMapping, 'data') private readonly allMappings: Repository<SellerMapping>,
    @InjectRepository(SellerPlatform, 'data') private readonly platforms: Repository<SellerPlatform>,
    private readonly catalog: SellerCatalogReader,
    private readonly settings: SellerSettingsService,
    private readonly mappings: SellerMappingsService,
  ) {}

  /** SKU by SKU what a marketplace would get, and what it would refuse. */
  async preview(businessId: string, query: PreviewQueryDto, mediaBase: string) {
    const { platform, market, rows } = await this.checkAll(businessId, query.platformId, mediaBase);
    const search = query.search?.trim().toLowerCase();
    const counts = noCounts();
    const chosen: Checked[] = [];
    for (const row of rows) {
      if (search && !isFound(row.item, search)) continue;
      counts[row.state]++;
      if (!query.state || query.state === row.state) chosen.push(row);
    }
    const page = query.page ?? 1;
    return {
      platformId: platform.id,
      /** true: the file is a sheet to type in by hand, and downloading it changes no status. */
      byHand: isTypedByHand(platform),
      /** Of what the search found; `state` only chooses the rows. */
      counts,
      /** How many SKUs the upload file would have, whatever is searched. */
      inFile: rows.filter(r => !r.check.problems.length && r.state !== 'live').length,
      total: chosen.length,
      page,
      pageSize: PAGE_SIZE,
      /** The headings of `rows[].cells`. */
      columns: market.columns.map(c => c.name),
      rows: chosen.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(row => this.view(market, row)),
    };
  }

  /** The marketplaces that are shown, each with its rules and the seller's own listings on it, and the whole catalog. */
  private async everywhere(businessId: string) {
    const [platforms, mappings, pricing, items, rows] = await Promise.all([
      this.platforms.find({ order: { sortOrder: 'ASC', name: 'ASC' } }),
      this.allMappings.findBy({ businessId }),
      this.settings.pricing(businessId),
      this.catalog.all(businessId),
      // Plain rows, not entities: there can be one for each SKU on each marketplace.
      this.listings
        .createQueryBuilder('l')
        .select('l.platformId', 'platformId')
        .addSelect('l.skuId', 'skuId')
        .addSelect('l.status', 'status')
        .addSelect('l.title', 'title')
        .addSelect('l.pricePaise', 'pricePaise')
        .where({ businessId })
        .getRawMany<Pick<SellerListing, 'platformId' | 'skuId' | 'status' | 'title' | 'pricePaise'>>(),
    ]);
    const own = new Map<string, Map<string, (typeof rows)[number]>>();
    for (const row of rows) {
      const map = own.get(row.platformId) ?? new Map<string, typeof row>();
      own.set(row.platformId, map.set(row.skuId, row));
    }
    const finders = new Map<string, BannedFinder>();
    const markets = platforms
      .filter(p => p.isActive || own.has(p.id))
      .map(platform => ({
        platform,
        market: prepareMarket(platform, mappings.find(m => m.platformId === platform.id) ?? null, pricing, '', finders),
        own: own.get(platform.id),
      }));
    return { items, markets };
  }

  /** The same counts for each marketplace, for all SKUs at once. */
  async summary(businessId: string) {
    const { items, markets } = await this.everywhere(businessId);
    const answer: ({ platformId: string; name: string; byHand: boolean; inFile: number } & ReturnType<
      typeof noCounts
    >)[] = [];
    for (const { platform, market, own } of markets) {
      const counts = noCounts();
      let inFile = 0;
      for (const item of items) {
        const listing = own?.get(item.sku.id) ?? null;
        const check = checkListing(market, item, listing);
        const state = stateOf(listing?.status, check);
        counts[state]++;
        if (!check.problems.length && state !== 'live') inFile++;
      }
      answer.push({ platformId: platform.id, name: platform.name, byHand: isTypedByHand(platform), inFile, ...counts });
      await nextTurn(); // other requests are answered in between
    }
    return { skus: items.length, platforms: answer };
  }

  /** A page of SKUs, each with its state on every marketplace; `cells` are in the order of `platforms`. */
  async matrix(businessId: string, query: MatrixQueryDto) {
    const { items, markets } = await this.everywhere(businessId);
    const search = query.search?.trim().toLowerCase();
    const found = search ? items.filter(item => isFound(item, search)) : items;
    const page = query.page ?? 1;
    return {
      total: found.length,
      page,
      pageSize: PAGE_SIZE,
      platforms: markets.map(({ platform }) => ({ platformId: platform.id, name: platform.name })),
      rows: found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(item => ({
        skuId: item.sku.id,
        sku: item.sku.sku,
        name: item.product.name,
        cells: markets.map(({ market, own }) => {
          const listing = own?.get(item.sku.id) ?? null;
          const check = checkListing(market, item, listing);
          return { state: stateOf(listing?.status, check), problems: check.problems.length };
        }),
      })),
    };
  }

  async save(businessId: string, platformId: string, skuId: string, dto: SaveListingDto, mediaBase: string) {
    const platform = await this.mappings.platform(businessId, platformId);
    const item = (await this.catalog.byId(businessId, [skuId])).get(skuId);
    if (!item) throw new NotFoundException('SKU not found');
    const { mrpPaise } = item.sku;
    if (dto.pricePaise && mrpPaise !== null && dto.pricePaise > mrpPaise)
      throw new BadRequestException(`The price cannot be more than the MRP, ₹${mrpPaise / 100}`);
    const { title, pricePaise, channelListingId, status, reason } = dto;
    const changes: Partial<SellerListing> = {
      ...(title !== undefined && { title }),
      ...(pricePaise !== undefined && { pricePaise }),
      ...(channelListingId !== undefined && { channelListingId }),
      ...(status && this.statusValues(status, reason)),
    };
    if (Object.keys(changes).length) await this.store(businessId, platformId, [{ ...changes, skuId }]);

    const [market, listing] = await Promise.all([
      this.market(businessId, platform, mediaBase),
      this.listings.findOneBy({ businessId, platformId, skuId }),
    ]);
    const check = checkListing(market, item, listing);
    return this.view(market, { item, listing, check, state: stateOf(listing?.status, check) });
  }

  async saveStatus(businessId: string, dto: SaveStatusDto): Promise<{ changed: number }> {
    await this.mappings.platform(businessId, dto.platformId);
    const skuIds = [...new Set(dto.skuIds)];
    if ((await this.catalog.byId(businessId, skuIds)).size !== skuIds.length)
      throw new NotFoundException('SKU not found');
    const values = this.statusValues(dto.status);
    await this.store(
      businessId,
      dto.platformId,
      skuIds.map(skuId => ({ ...values, skuId })),
    );
    return { changed: skuIds.length };
  }

  /**
   * The upload file: every SKU without a problem. They become "submitted"; the others stay "draft", with the reason.
   * What is live already is left out, because many marketplaces answer "exists already" for it; with `live` it is in
   * the file too, and stays live.
   */
  async file(businessId: string, platformId: string, format: 'xlsx' | 'csv', live: boolean, mediaBase: string) {
    const checked = await this.checkAll(businessId, platformId, mediaBase);
    const ready = this.ready(checked, live);
    const { platform, mapping, market } = checked;
    const table: Cell[][] = [market.columns.map(c => c.name), ...ready.map(r => cellsOf(market, r.item, r.listing))];
    const file = await this.toFile(
      `${platform.id}-${isTypedByHand(platform) ? 'listing-sheet' : 'listings'}`,
      format,
      mapping?.sheetName ?? 'Listings',
      table,
    );
    await this.markSubmitted(businessId, platform, checked.rows, ready);
    return file;
  }

  /** The same rows, in the marketplace's own empty file. */
  async fill(
    businessId: string,
    platformId: string,
    fileName: string,
    buffer: Buffer,
    live: boolean,
    mediaBase: string,
  ) {
    const checked = await this.checkAll(businessId, platformId, mediaBase);
    const { platform, mapping, market } = checked;
    if (!mapping?.columns.length)
      throw new BadRequestException(
        `First let the mapping of ${platform.name} read this file, so it is known what goes in each column`,
      );
    const ready = this.ready(checked, live);
    const filled = await fillOwnFile(
      fileName,
      buffer,
      mapping,
      ready.map(r => cellsOf(market, r.item, r.listing)),
    );
    await this.markSubmitted(businessId, platform, checked.rows, ready);
    const type = /\.xlsm$/i.test(fileName) ? 'xlsm' : 'xlsx';
    return this.named(`${platform.id}-filled`, type, filled);
  }

  /** Stock and prices of the whole catalog, for a marketplace that is kept up to date by file. */
  async stockFile(businessId: string, platformId: string, format: 'xlsx' | 'csv'): Promise<SellerFile> {
    const { platform, rows } = await this.checkAll(businessId, platformId, '');
    if (!rows.length) throw new BadRequestException('There is no product in the catalog yet');
    const rupees = (paise: number | null) => (paise === null ? null : paise / 100);
    return this.toFile(`${platform.id}-stock-and-price`, format, 'Stock and price', [
      ['SKU', 'Stock', 'Price', 'MRP'],
      ...rows.map(({ item: { sku }, check }) => [sku.sku, sku.stock, rupees(check.pricePaise), rupees(sku.mrpPaise)]),
    ]);
  }

  /** What the marketplace answered: live or rejected, the reason, and its own id of the listing. */
  async importResult(businessId: string, platformId: string, fileName: string, buffer: Buffer) {
    await this.mappings.platform(businessId, platformId);
    const { rows, notRead } = await readTableFile(fileName, buffer, MAX_SKUS);
    const { results, unknownWords, columns } = readResults(rows);
    const known = await this.catalog.bySku(businessId, [...results.keys()]);
    const count = { live: 0, rejected: 0, waiting: 0 };
    const unknownSkus: string[] = [];
    const changes: Values[] = [];
    for (const [code, { outcome, reason, channelListingId }] of results) {
      const item = known.get(code);
      if (!item) {
        unknownSkus.push(code);
        continue;
      }
      count[outcome]++;
      const values: Partial<SellerListing> = {
        ...(outcome !== 'waiting' && this.statusValues(outcome, reason)),
        ...(channelListingId && { channelListingId }), // an empty cell does not take the id away
      };
      if (Object.keys(values).length) changes.push({ ...values, skuId: item.sku.id });
    }
    await this.store(businessId, platformId, changes);
    return {
      ...count,
      columns,
      unknownWords: unknownWords.slice(0, MAX_SHOWN),
      unknownSkus: unknownSkus.slice(0, MAX_SHOWN),
      unknownSkuCount: unknownSkus.length,
      /** Rows past the first 20,000. */
      notRead,
    };
  }

  private async market(
    businessId: string,
    platform: SellerPlatform,
    mediaBase: string,
    mapping?: SellerMapping | null,
  ) {
    const [own, pricing] = await Promise.all([
      mapping === undefined ? this.mappings.of(businessId, platform.id) : mapping,
      this.settings.pricing(businessId),
    ]);
    return prepareMarket(platform, own, pricing, mediaBase);
  }

  private async checkAll(businessId: string, platformId: string, mediaBase: string) {
    const platform = await this.mappings.platform(businessId, platformId);
    const mapping = await this.mappings.of(businessId, platformId);
    const [market, items, listings] = await Promise.all([
      this.market(businessId, platform, mediaBase, mapping),
      this.catalog.all(businessId),
      this.listings.findBy({ businessId, platformId }),
    ]);
    const own = new Map(listings.map(l => [l.skuId, l]));
    const rows = items.map((item): Checked => {
      const listing = own.get(item.sku.id) ?? null;
      const check = checkListing(market, item, listing);
      return { item, listing, check, state: stateOf(listing?.status, check) };
    });
    return { platform, mapping, market, rows };
  }

  private view(market: Market, { item, listing, check, state }: Checked) {
    const { sku, product } = item;
    const [photo] = photosOf(product);
    return {
      skuId: sku.id,
      productId: product.id,
      sku: sku.sku,
      name: product.name,
      color: sku.color,
      size: sku.size,
      photo: photo ? photoLink(photo, market.mediaBase) : null,
      state,
      /** Why the marketplace rejected it. */
      reason: state === 'rejected' ? (listing?.reason ?? null) : null,
      title: check.title,
      pricePaise: check.pricePaise,
      mrpPaise: sku.mrpPaise,
      ownTitle: listing?.title ?? null,
      ownPricePaise: listing?.pricePaise ?? null,
      channelListingId: listing?.channelListingId ?? null,
      paused: listing?.paused ?? false,
      submittedAt: listing?.submittedAt ?? null,
      problems: check.problems,
      warnings: check.warnings,
      cells: cellsOf(market, item, listing),
    };
  }

  private ready({ platform, rows }: { platform: SellerPlatform; rows: Checked[] }, live: boolean): Checked[] {
    const ready = rows.filter(r => !r.check.problems.length && (live || r.state !== 'live'));
    if (ready.length) return ready;
    const problems = rows.filter(r => r.state !== 'live' && r.check.problems.length).length;
    throw new BadRequestException(
      problems
        ? `No product is ready for ${platform.name}. SKUs with problems to fix first: ${problems}`
        : rows.length
          ? `Every product is live on ${platform.name} already`
          : 'There is no product in the catalog yet',
    );
  }

  /** After the file was made. A sheet to type in changes nothing: only the seller knows when it was typed. */
  private async markSubmitted(businessId: string, platform: SellerPlatform, rows: Checked[], ready: Checked[]) {
    if (isTypedByHand(platform)) return;
    // Making the file takes seconds: a result that was imported meanwhile stays.
    const now = await this.listings.find({
      where: { businessId, platformId: platform.id },
      select: { id: true, skuId: true, status: true },
    });
    const statuses = new Map(now.map(l => [l.skuId, l.status]));
    const same = ({ item, listing }: Checked) => statuses.get(item.sku.id) === listing?.status;
    const values = this.statusValues('submitted');
    await this.store(
      businessId,
      platform.id,
      ready.filter(r => r.state !== 'live' && same(r)).map(r => ({ ...values, skuId: r.item.sku.id })),
    );
    // Only of drafts: what the marketplace said about the others is worth more.
    const reasons = rows.filter(same).flatMap(({ item, listing, check, state }) => {
      const reason = check.problems
        .map(p => p.message)
        .join('; ')
        .slice(0, MAX_REASON);
      return state === 'problems' && listing?.reason !== reason ? [{ skuId: item.sku.id, reason }] : [];
    });
    await this.store(businessId, platform.id, reasons);
  }

  private statusValues(status: ListingStatus, reason: string | null = null) {
    return {
      status,
      reason: status === 'rejected' ? reason : null,
      ...(status === 'submitted' && { submittedAt: new Date() }),
    };
  }

  /** Writes only the columns that are given, for SKUs with and without a row, in few statements. */
  private async store(businessId: string, platformId: string, changes: Values[]): Promise<void> {
    const alike = new Map<string, Values[]>(); // one statement changes the same columns in all of its rows
    for (const row of changes) {
      const columns = Object.keys(row).sort().join();
      const rows = alike.get(columns);
      if (rows) rows.push(row);
      else alike.set(columns, [row]);
    }
    for (const rows of alike.values()) {
      const columns = Object.keys(rows[0]).filter(c => c !== 'skuId');
      for (let i = 0; i < rows.length; i += CHUNK)
        await this.listings
          .createQueryBuilder()
          .insert()
          .values(rows.slice(i, i + CHUNK).map(row => ({ ...row, businessId, platformId })))
          .orUpdate([...columns, 'updatedAt'], ['businessId', 'platformId', 'skuId'])
          .updateEntity(false)
          .execute();
    }
  }

  private async toFile(name: string, format: 'xlsx' | 'csv', sheet: string, rows: Cell[][]): Promise<SellerFile> {
    return this.named(name, format, format === 'csv' ? writeCsv(rows) : await writeWorkbook([{ name: sheet, rows }]));
  }

  private named(name: string, type: keyof typeof MIME, buffer: Buffer): SellerFile {
    return { buffer, name: `${name}-${localDay('Asia/Kolkata', new Date()).date}.${type}`, mimeType: MIME[type] };
  }
}
