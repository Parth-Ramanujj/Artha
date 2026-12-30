import type { Cell } from '../../../common/utils/workbook';
import type { CatalogItem } from '../catalog/seller-catalog-reader.service';

/** One SKU as one marketplace gets it: the catalog, with what is different there. */
export interface FieldSource extends CatalogItem {
  title: string;
  pricePaise: number | null;
  /** The marketplace's own category where the mapping has one, else the seller's. */
  category: string | null;
  /** The public link of photo n (from 1); null past the most photos the marketplace takes. */
  photo: (n: number) => string | null;
}

export interface ListingField {
  key: string;
  label: string;
  /** Headings that mean this field, compared without case, spaces and signs. */
  aliases: string[];
  value: (source: FieldSource) => Cell;
  /** Not a standard column: another one says the same. */
  extra?: true;
}

export const bulletsOf = (product: { bullets: string | null }): string[] =>
  (product.bullets ?? '')
    .split('|')
    .map(b => b.trim())
    .filter(Boolean);

const rupees = (paise: number | null): Cell => (paise === null ? null : paise / 100);
/** As many as a product can have here; Etsy takes them all. */
const PHOTOS = 20;
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const each = (names: string[], endings: string[]) => names.flatMap(name => endings.map(end => `${name} ${end}`));

const WEIGHTS = ['', 'net ', 'product ', 'item ', 'package ', 'packaging ', 'shipping '].map(w => `${w}weight`);
const GRAMS = ['', 'g', 'gm', 'gms', 'grams', 'in g', 'in gm', 'in gms', 'in grams'];
const KILOS = ['kg', 'kgs', 'kilograms', 'in kg', 'in kgs', 'in kilograms'];
const CM = ['', 'cm', 'cms', 'centimeters', 'in cm', 'in cms', 'in centimeters'];
const sides = (side: string) => ['', 'package ', 'packaging ', 'product ', 'item ', 'shipping '].map(p => p + side);
const makers = (who: string, by: string) => [
  who,
  by,
  ...each(
    [who],
    ['name', 'details', 'information', 'address', 'name and address', 'name address', 'contact information'],
  ),
];

/** Everything a column of an upload file can take from the catalog. The cost price is never one of them. */
export const LISTING_FIELDS: ListingField[] = [
  {
    key: 'sku',
    label: 'SKU',
    aliases: ['sku', 'seller sku', 'item sku', 'sku id', 'sku code', 'seller sku id', 'seller sku code', 'vendor sku'],
    value: s => s.sku.sku,
  },
  {
    key: 'group',
    label: 'Product group (same for all sizes and colours)',
    aliases: [
      'parent sku',
      'parent',
      'parent id',
      'group id',
      'product group',
      'product group id',
      'item group id',
      'style group id',
      'variant group id',
    ],
    value: s => s.product.id,
  },
  { key: 'name', label: 'Name in the catalog', aliases: ['catalog name'], value: s => s.product.name, extra: true },
  {
    key: 'title',
    label: 'Title',
    aliases: ['title', 'product title', 'listing title', 'product name', 'item name', 'name', 'style name'],
    value: s => s.title,
  },
  {
    key: 'description',
    label: 'Description',
    aliases: ['description', 'product description', 'item description', 'long description', 'about the product'],
    value: s => s.product.description,
  },
  {
    key: 'bullets',
    label: 'All bullet points in one cell',
    aliases: ['bullets', 'bullet points', 'key features', 'features', 'highlights', 'key highlights'],
    value: s => bulletsOf(s.product).join(' | ') || null,
    extra: true,
  },
  ...upTo(5).map((n): ListingField => ({
    key: `bullet${n}`,
    label: `Bullet point ${n}`,
    aliases: each(['bullet', 'bullet point', 'key feature', 'feature', 'highlight', 'key highlight'], [`${n}`]),
    value: s => bulletsOf(s.product)[n - 1] ?? null,
  })),
  {
    key: 'keywords',
    label: 'Keywords',
    aliases: ['keywords', 'search keywords', 'search terms', 'generic keyword', 'generic keywords', 'tags'],
    value: s => s.product.keywords,
  },
  {
    key: 'category',
    label: 'Category (of the marketplace)',
    aliases: [
      'category',
      'category name',
      'product category',
      'sub category',
      'product type',
      'item type',
      'article type',
    ],
    value: s => s.category,
  },
  { key: 'brand', label: 'Brand', aliases: ['brand', 'brand name'], value: s => s.product.brand },
  {
    key: 'color',
    label: 'Colour',
    aliases: ['color', 'colour', 'color name', 'colour name', 'brand color', 'brand colour'],
    value: s => s.sku.color,
  },
  { key: 'size', label: 'Size', aliases: ['size', 'size name', 'brand size'], value: s => s.sku.size },
  {
    key: 'packSize',
    label: 'Pack size',
    aliases: ['pack size', 'pack of', 'package quantity', 'item package quantity', 'unit count', 'net quantity'],
    value: s => s.sku.packSize,
  },
  {
    key: 'mrp',
    label: 'MRP',
    aliases: ['mrp', 'mrp inr', 'maximum retail price', 'max retail price'],
    value: s => rupees(s.sku.mrpPaise),
  },
  {
    key: 'price',
    label: 'Selling price',
    aliases: [
      'price',
      'price inr',
      'selling price',
      'your selling price',
      'your price',
      'our price',
      'sale price',
      'offer price',
      'standard price',
      'listing price',
      'meesho price',
    ],
    value: s => rupees(s.pricePaise),
  },
  {
    key: 'stock',
    label: 'Stock',
    aliases: [
      'stock',
      'quantity',
      'qty',
      'inventory',
      'stock quantity',
      'stock count',
      'available stock',
      'inventory quantity',
    ],
    value: s => s.sku.stock,
  },
  {
    key: 'ean',
    label: 'EAN / UPC / GTIN',
    aliases: [
      'ean',
      'upc',
      'gtin',
      'ean code',
      'ean number',
      'ean upc',
      'ean upc gtin',
      'barcode',
      'external product id',
    ],
    value: s => s.sku.ean,
  },
  {
    key: 'hsn',
    label: 'HSN code',
    aliases: ['hsn', 'hsn code', 'hsn number', 'hsn id', 'hsn sac', 'hsn sac code'],
    value: s => s.product.hsn,
  },
  {
    key: 'gstRate',
    label: 'GST %',
    aliases: ['gst', 'gst rate', 'gst percent', 'gst percentage', 'gst slab', 'tax rate', 'tax code', 'tax percentage'],
    value: s => s.product.gstRate,
  },
  { key: 'weightG', label: 'Weight (g)', aliases: each(WEIGHTS, GRAMS), value: s => s.product.weightG },
  {
    key: 'weightKg',
    label: 'Weight (kg)',
    aliases: each(WEIGHTS, KILOS),
    value: s => (s.product.weightG === null ? null : s.product.weightG / 1000),
    extra: true,
  },
  { key: 'lengthCm', label: 'Length (cm)', aliases: each(sides('length'), CM), value: s => s.product.lengthCm },
  {
    key: 'widthCm',
    label: 'Width (cm)',
    aliases: each([...sides('width'), ...sides('breadth')], CM),
    value: s => s.product.widthCm,
  },
  { key: 'heightCm', label: 'Height (cm)', aliases: each(sides('height'), CM), value: s => s.product.heightCm },
  {
    key: 'countryOfOrigin',
    label: 'Country of origin',
    aliases: ['country of origin', 'origin country', 'country', 'country of manufacture', 'made in'],
    value: s => s.product.countryOfOrigin,
  },
  {
    key: 'material',
    label: 'Material',
    aliases: ['material', 'fabric', 'material type', 'fabric type', 'material composition'],
    value: s => s.product.material,
  },
  {
    key: 'care',
    label: 'Care',
    aliases: ['care', 'care instruction', 'care instructions', 'wash care', 'fabric care'],
    value: s => s.product.care,
  },
  {
    key: 'manufacturer',
    label: 'Manufacturer',
    aliases: makers('manufacturer', 'manufactured by'),
    value: s => s.product.manufacturer,
  },
  { key: 'packer', label: 'Packer', aliases: makers('packer', 'packed by'), value: s => s.product.packer },
  { key: 'importer', label: 'Importer', aliases: makers('importer', 'imported by'), value: s => s.product.importer },
  {
    key: 'fssaiNo',
    label: 'FSSAI number',
    aliases: each(['fssai'], ['', 'no', 'number', 'code', 'license', 'licence', 'license number', 'licence number']),
    value: s => s.product.fssaiNo,
  },
  {
    key: 'shelfLifeDays',
    label: 'Shelf life (days)',
    aliases: ['shelf life', 'shelf life days', 'shelf life in days'],
    value: s => s.product.shelfLifeDays,
  },
  { key: 'sizeChart', label: 'Size chart', aliases: ['size chart', 'size guide'], value: s => s.product.sizeChart },
  {
    key: 'videoUrl',
    label: 'Video link',
    aliases: ['video', 'video url', 'video link', 'product video'],
    value: s => s.product.videoUrl,
  },
  ...upTo(PHOTOS).map((n): ListingField => ({
    key: `image${n}`,
    label: `Photo ${n} link`,
    aliases: [
      ...each(['image', 'image url', 'image link', 'product image', 'photo'], [`${n}`]),
      ...each([`image ${n}`], ['url', 'link']),
      // Amazon counts the others from 1, after the main one.
      ...(n > 1
        ? each(['other image', 'other image url', 'additional image', 'additional image url'], [`${n - 1}`])
        : [
            'image',
            'image url',
            'image link',
            'images',
            'main image',
            'main image url',
            'main image link',
            'front image',
          ]),
    ],
    value: s => s.photo(n),
  })),
];

export const FIELD_BY_KEY = new Map(LISTING_FIELDS.map(f => [f.key, f]));

const compact = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const BY_ALIAS = new Map(LISTING_FIELDS.flatMap(f => f.aliases.map(a => [compact(a), f.key] as const)));
/** In brackets after a heading: a unit the catalog does not have, so the number would be wrong there. */
const OTHER_UNIT =
  /^(in|(in)?(inch|inches|mm|m|meters?|metres?|ft|feet|kgs?|lbs?|pounds?|oz|ounces?|mg|usd|months?|years?))$/;

/** The field a heading of a marketplace's file means, or null. */
export function guessField(heading: string): string | null {
  const text = heading.slice(0, 300).replace(/\b(mandatory|required|compulsory|optional)\b/gi, ' ');
  const whole = BY_ALIAS.get(compact(text));
  if (whole) return whole;
  if (OTHER_UNIT.test(compact(/[([]([^)\]]*)/.exec(text)?.[1] ?? ''))) return null;
  return BY_ALIAS.get(compact(text.replace(/[([][^)\]]*[)\]]/g, ' '))) ?? null;
}

/** Does the marketplace mark this heading as one that must be filled in? */
export const looksRequired = (heading: string): boolean =>
  /\*|\b(mandatory|required|compulsory)\b/i.test(heading) && !/\bnot (mandatory|required)\b/i.test(heading);

/** The columns for a marketplace without a mapping of its own. */
export const standardFields = (maxPhotos: number): ListingField[] =>
  LISTING_FIELDS.filter(f => !f.extra && !(f.key.startsWith('image') && Number(f.key.slice(5)) > maxPhotos));
