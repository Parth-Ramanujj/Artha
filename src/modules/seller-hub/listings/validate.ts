import type { Cell } from '../../../common/utils/workbook';
import { findBannedWords } from '../assist/clean';
import { checkPhotos } from '../assist/photo-check';
import type { CatalogItem } from '../catalog/seller-catalog-reader.service';
import { photoUrl } from '../catalog/seller-photos.service';
import type { MappingColumn, SellerListing, SellerMapping } from '../entities/seller-listing.entity';
import type { SellerPlatform } from '../entities/seller-platform.entity';
import type { ProductImage, SellerProduct } from '../entities/seller-product.entity';
import type { PricingSettings } from '../entities/seller-settings.entity';
import { channelPrice } from '../pricing/pricing';
import { imageRulesOf, listingRulesOf, type ImageRules, type ListingRules } from '../seller-rules';
import { bulletsOf, FIELD_BY_KEY, standardFields, type FieldSource, type ListingField } from './listing-fields';

export type ProblemCode =
  | 'title_long'
  | 'description_long'
  | 'bullets_many'
  | 'banned_word'
  | 'photos_few'
  | 'photos_many'
  | 'photos_unfit'
  | 'price_missing'
  | 'price_over_mrp'
  | 'hsn_missing'
  | 'gst_missing'
  | 'ean_missing'
  | 'weight_missing'
  | 'fssai_missing'
  | 'category_missing'
  | 'category_unmapped'
  | 'column_empty';

export interface ListingProblem {
  code: ProblemCode;
  message: string;
  /** Where the seller changes it. */
  fixIn: 'listing' | 'catalog' | 'images' | 'mapping';
  /** A key of LISTING_FIELDS. */
  field?: string;
}

export interface ListingCheck {
  title: string;
  pricePaise: number | null;
  /** Any of these keeps the SKU out of the upload file. */
  problems: ListingProblem[];
  warnings: ListingProblem[];
}

interface Column extends Pick<MappingColumn, 'name' | 'fixed' | 'required'> {
  field: ListingField | null;
  values: Map<string, string>;
}

/** One marketplace with one business's mapping, worked out once for all of its SKUs. */
export interface Market {
  id: string;
  name: string;
  rules: ListingRules;
  photos: ImageRules;
  columns: Column[];
  /** Our category → the marketplace's. */
  categories: Map<string, string>;
  /** false: the marketplace's own columns have none for the category. */
  needsCategory: boolean;
  pricing: PricingSettings;
  mediaBase: string;
  banned: BannedFinder;
}

type OwnValues = Pick<SellerListing, 'title' | 'pricePaise'>;
type Mapping = Pick<SellerMapping, 'categories' | 'columns'>;

const lower = (text: string) => text.trim().toLowerCase();
const lookup = (words: Record<string, string>) =>
  new Map(Object.entries(words).map(([own, theirs]) => [lower(own), theirs]));

export type BannedFinder = (text: string | null) => string[];

/** Remembers each text: all sizes of a product, and all marketplaces with the same words, share it. */
function bannedFinder(words: string[]): BannedFinder {
  const known = new Map<string, string[]>();
  return text => {
    if (!text) return [];
    let found = known.get(text);
    if (!found) known.set(text, (found = findBannedWords(text, words)));
    return found;
  };
}

/** `finders`: give the same Map to every marketplace of one request, so equal lists of words are searched once. */
export function prepareMarket(
  platform: SellerPlatform,
  mapping: Mapping | null,
  pricing: PricingSettings,
  mediaBase: string,
  finders = new Map<string, BannedFinder>(),
): Market {
  const rules = listingRulesOf(platform);
  const photos = imageRulesOf(platform);
  const words = JSON.stringify(rules.bannedWords);
  const banned = finders.get(words) ?? bannedFinder(rules.bannedWords);
  finders.set(words, banned);
  const own = mapping?.columns.length ? mapping.columns : null;
  const categories = lookup(mapping?.categories ?? {});
  return {
    id: platform.id,
    name: platform.name,
    rules,
    photos,
    columns: own
      ? own.map(c => ({ ...c, field: FIELD_BY_KEY.get(c.field ?? '') ?? null, values: lookup(c.values) }))
      : standardFields(photos.maxPhotos).map(field => ({
          name: field.label,
          field,
          fixed: null,
          required: false,
          values: new Map(),
        })),
    categories,
    needsCategory: !own || own.some(c => c.field === 'category'),
    pricing,
    mediaBase,
    banned,
  };
}

export const photosOf = (product: SellerProduct): ProductImage[] => product.images.filter(i => i.key || i.url);

export const photoLink = (image: ProductImage, mediaBase: string): string =>
  (image.key ? mediaBase : '') + photoUrl(image);

function sourceOf(market: Market, item: CatalogItem, own: OwnValues | null): FieldSource {
  const { product, sku } = item;
  return {
    ...item,
    title: own?.title?.trim() || product.title?.trim() || product.name.trim(),
    pricePaise: channelPrice(sku, market.id, market.pricing, own),
    category: market.categories.get(lower(product.category ?? '')) ?? product.category,
    photo: n => {
      const image = n <= market.photos.maxPhotos ? photosOf(product)[n - 1] : undefined;
      return image ? photoLink(image, market.mediaBase) : null;
    },
  };
}

function valueOf(column: Column, source: FieldSource): Cell {
  const value = column.field?.value(source) ?? null;
  if (value === null || value === '') return column.fixed;
  return column.values.get(lower(String(value))) ?? value;
}

/** The row of the upload file, in the order of `market.columns`. */
export function cellsOf(market: Market, item: CatalogItem, own: OwnValues | null): Cell[] {
  const source = sourceOf(market, item, own);
  return market.columns.map(column => valueOf(column, source));
}

const money = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

/** What this marketplace would refuse about this SKU, and where to fix it. */
export function checkListing(market: Market, item: CatalogItem, own: OwnValues | null): ListingCheck {
  const { sku, product } = item;
  const { rules, photos, name } = market;
  const source = sourceOf(market, item, own);
  const { title, pricePaise } = source;
  const problems: ListingProblem[] = [];
  const warnings: ListingProblem[] = [];

  if (title.length > rules.titleMax)
    problems.push({
      code: 'title_long',
      field: 'title',
      fixIn: 'listing',
      message: `The title has ${title.length} characters, ${name} takes ${rules.titleMax}`,
    });
  const description = product.description?.trim() ?? '';
  if (description.length > rules.descriptionMax)
    problems.push({
      code: 'description_long',
      field: 'description',
      fixIn: 'catalog',
      message: `The description has ${description.length} characters, ${name} takes ${rules.descriptionMax}`,
    });
  const bullets = bulletsOf(product).length;
  if (bullets > rules.bulletsMax)
    problems.push({
      code: 'bullets_many',
      field: 'bullets',
      fixIn: 'catalog',
      message: `There are ${bullets} bullet points, ${name} takes ${rules.bulletsMax}`,
    });
  for (const [field, part, text] of [
    ['title', 'title', title],
    ['bullets', 'bullet points', product.bullets],
    ['description', 'description', product.description],
  ] as const) {
    const words = market.banned(text);
    if (words.length)
      problems.push({
        code: 'banned_word',
        field,
        fixIn: field === 'title' ? 'listing' : 'catalog',
        message: `${name} does not allow this in the ${part}: ${words.join(', ')}`,
      });
  }

  if (!pricePaise) {
    problems.push({ code: 'price_missing', field: 'price', fixIn: 'catalog', message: 'There is no selling price' });
  } else if (sku.mrpPaise !== null && pricePaise > sku.mrpPaise)
    problems.push({
      code: 'price_over_mrp',
      field: 'price',
      fixIn: own?.pricePaise != null ? 'listing' : 'catalog',
      message: `The price ${money(pricePaise)} is above the MRP ${money(sku.mrpPaise)}`,
    });

  const missing = (code: ProblemCode, field: string, message: string) =>
    problems.push({ code, field, fixIn: 'catalog', message });
  if (rules.hsnRequired && !product.hsn) missing('hsn_missing', 'hsn', 'The HSN code is missing');
  if (rules.gstRequired && product.gstRate === null) missing('gst_missing', 'gstRate', 'The GST % is missing');
  if (rules.eanRequired && !sku.ean) missing('ean_missing', 'ean', 'The EAN is missing');
  if (rules.weightRequired && !product.weightG) missing('weight_missing', 'weightG', 'The weight is missing');
  if (product.shelfLifeDays && !product.fssaiNo)
    missing('fssai_missing', 'fssaiNo', 'It has a shelf life, so it counts as food and needs an FSSAI number');

  const images = photosOf(product);
  if (images.length < photos.minPhotos)
    problems.push({
      code: 'photos_few',
      field: 'image1',
      fixIn: 'images',
      message: `${name} needs ${photos.minPhotos} ${photos.minPhotos === 1 ? 'photo' : 'photos'}, this product has ${images.length}`,
    });
  if (images.length > photos.maxPhotos)
    warnings.push({
      code: 'photos_many',
      fixIn: 'images',
      message: `${name} takes ${photos.maxPhotos} photos: only the first ${photos.maxPhotos} are sent`,
    });
  const unfit = checkPhotos(images, photos).photos.filter(
    p => p.sent && !(p.minPx && p.maxKb && p.aspect && p.whiteBackground),
  ).length;
  if (unfit)
    warnings.push({
      code: 'photos_unfit',
      fixIn: 'images',
      message: `${unfit} of the photos do not have the size, shape or background ${name} asks for`,
    });

  if (market.needsCategory && !market.categories.has(lower(product.category ?? '')))
    problems.push(
      product.category
        ? {
            code: 'category_unmapped',
            field: 'category',
            fixIn: 'mapping',
            message: `Choose the ${name} category for "${product.category}"`,
          }
        : { code: 'category_missing', field: 'category', fixIn: 'catalog', message: 'The product has no category' },
    );

  for (const column of market.columns) {
    if (!column.required || valueOf(column, source) !== null) continue;
    const { field } = column;
    if (field && problems.some(p => p.field === field.key)) continue; // already said
    problems.push({
      code: 'column_empty',
      field: field?.key,
      fixIn: !field ? 'mapping' : field.key.startsWith('image') ? 'images' : 'catalog',
      message: field
        ? `The column "${column.name}" must be filled in, and "${field.label}" is empty`
        : `The column "${column.name}" must be filled in: choose a field or a fixed text for it`,
    });
  }
  return { title, pricePaise, problems, warnings };
}
