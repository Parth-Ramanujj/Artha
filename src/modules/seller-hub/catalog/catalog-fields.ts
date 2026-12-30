import { isURL } from 'class-validator';
import type { ProductSnapshot } from '../entities/seller-product-version.entity';
import { isFssai } from '../seller-validators';
import { MAX_STOCK } from './seller-stock.service';

type ProductKey = Exclude<keyof ProductSnapshot['product'], 'images' | 'status'>;
type SkuKey = Exclude<keyof ProductSnapshot['skus'][number], 'id' | 'sortOrder'> | 'stock';

export interface CatalogField {
  key: ProductKey | SkuKey;
  level: 'product' | 'sku';
  /** Also the heading in the exported file. */
  label: string;
  /** Money is paise in a request and rupees in a file. */
  type: 'text' | 'number' | 'money' | 'percent';
  /** The most characters of a text, otherwise the largest value. */
  max: number;
  min?: number;
  /** Digits after the point; left out: whole numbers only. */
  decimals?: number;
  multiline?: boolean;
  required?: boolean;
  readOnly?: boolean;
  /** Other headings a file can have for it. */
  aliases: string[];
}

const MAX_PAISE = 1_000_000_000; // ₹1 crore

/** Every field a seller can fill in: the grid, the form, the import and the export all use this list. */
export const CATALOG_FIELDS: CatalogField[] = [
  {
    key: 'sku',
    level: 'sku',
    label: 'SKU',
    type: 'text',
    max: 80,
    required: true,
    readOnly: true,
    aliases: ['seller sku', 'sku code', 'sku id', 'seller sku id', 'item sku', 'item code', 'product code'],
  },
  {
    key: 'name',
    level: 'product',
    label: 'Product name',
    type: 'text',
    max: 120,
    required: true,
    aliases: ['name', 'item name'],
  },
  { key: 'color', level: 'sku', label: 'Colour', type: 'text', max: 60, aliases: ['color', 'color name'] },
  { key: 'size', level: 'sku', label: 'Size', type: 'text', max: 60, aliases: ['size name'] },
  { key: 'packSize', level: 'sku', label: 'Pack size', type: 'text', max: 60, aliases: ['pack', 'pack of'] },
  { key: 'brand', level: 'product', label: 'Brand', type: 'text', max: 60, aliases: ['brand name'] },
  {
    key: 'category',
    level: 'product',
    label: 'Category',
    type: 'text',
    max: 80,
    aliases: ['product category', 'product type'],
  },
  {
    key: 'mrpPaise',
    level: 'sku',
    label: 'MRP',
    type: 'money',
    min: 1,
    max: MAX_PAISE,
    aliases: ['maximum retail price', 'list price', 'mrp inr', 'mrp rs'],
  },
  {
    key: 'pricePaise',
    level: 'sku',
    label: 'Selling price',
    type: 'money',
    min: 1,
    max: MAX_PAISE,
    aliases: ['price', 'sale price', 'offer price', 'your price', 'selling price inr'],
  },
  {
    key: 'costPaise',
    level: 'sku',
    label: 'Cost price',
    type: 'money',
    max: MAX_PAISE,
    aliases: ['cost', 'purchase price', 'buying price'],
  },
  {
    key: 'stock',
    level: 'sku',
    label: 'Stock (main warehouse)',
    type: 'number',
    max: MAX_STOCK,
    required: true,
    aliases: ['stock', 'qty', 'quantity', 'stock qty', 'stock quantity', 'available stock', 'inventory'],
  },
  {
    key: 'lowStockAt',
    level: 'sku',
    label: 'Low stock at',
    type: 'number',
    max: MAX_STOCK,
    aliases: ['low stock', 'low stock alert', 'reorder level'],
  },
  {
    key: 'ean',
    level: 'sku',
    label: 'EAN / GTIN',
    type: 'text',
    max: 14,
    aliases: ['ean', 'gtin', 'upc', 'ean code', 'ean upc', 'barcode', 'bar code'],
  },
  { key: 'hsn', level: 'product', label: 'HSN', type: 'text', max: 8, aliases: ['hsn code', 'hsn sac'] },
  {
    key: 'gstRate',
    level: 'product',
    label: 'GST %',
    type: 'percent',
    max: 100,
    decimals: 2,
    aliases: ['gst rate', 'gst percent', 'gst percentage', 'tax rate', 'tax %'],
  },
  {
    key: 'weightG',
    level: 'product',
    label: 'Weight (g)',
    type: 'number',
    min: 1,
    max: 1_000_000,
    aliases: ['weight', 'weight gm', 'weight gms', 'weight grams', 'weight in grams'],
  },
  {
    key: 'lengthCm',
    level: 'product',
    label: 'Length (cm)',
    type: 'number',
    min: 0.1,
    max: 10_000,
    decimals: 2,
    aliases: ['length', 'length in cm'],
  },
  {
    key: 'widthCm',
    level: 'product',
    label: 'Width (cm)',
    type: 'number',
    min: 0.1,
    max: 10_000,
    decimals: 2,
    aliases: ['width', 'width in cm', 'breadth', 'breadth cm'],
  },
  {
    key: 'heightCm',
    level: 'product',
    label: 'Height (cm)',
    type: 'number',
    min: 0.1,
    max: 10_000,
    decimals: 2,
    aliases: ['height', 'height in cm'],
  },
  {
    key: 'countryOfOrigin',
    level: 'product',
    label: 'Country of origin',
    type: 'text',
    max: 60,
    aliases: ['country', 'origin', 'made in'],
  },
  {
    key: 'material',
    level: 'product',
    label: 'Material',
    type: 'text',
    max: 200,
    aliases: ['fabric', 'material type'],
  },
  {
    key: 'care',
    level: 'product',
    label: 'Care instructions',
    type: 'text',
    max: 300,
    multiline: true,
    aliases: ['care', 'wash care', 'care instruction'],
  },
  {
    key: 'manufacturer',
    level: 'product',
    label: 'Manufacturer',
    type: 'text',
    max: 300,
    multiline: true,
    aliases: ['manufacturer details', 'manufacturer name and address', 'manufactured by'],
  },
  {
    key: 'packer',
    level: 'product',
    label: 'Packer',
    type: 'text',
    max: 300,
    multiline: true,
    aliases: ['packer details', 'packer name and address', 'packed by'],
  },
  {
    key: 'importer',
    level: 'product',
    label: 'Importer',
    type: 'text',
    max: 300,
    multiline: true,
    aliases: ['importer details', 'importer name and address', 'imported by'],
  },
  {
    key: 'fssaiNo',
    level: 'product',
    label: 'FSSAI number',
    type: 'text',
    max: 14,
    aliases: ['fssai', 'fssai no', 'fssai license number', 'fssai licence number', 'fssai license no'],
  },
  {
    key: 'shelfLifeDays',
    level: 'product',
    label: 'Shelf life (days)',
    type: 'number',
    min: 1,
    max: 36_500,
    aliases: ['shelf life', 'shelf life in days'],
  },
  {
    key: 'title',
    level: 'product',
    label: 'Marketplace title',
    type: 'text',
    max: 200,
    aliases: ['title', 'product title', 'listing title'],
  },
  {
    key: 'keywords',
    level: 'product',
    label: 'Keywords',
    type: 'text',
    max: 500,
    aliases: ['search keywords', 'search terms', 'tags'],
  },
  {
    key: 'description',
    level: 'product',
    label: 'Description',
    type: 'text',
    max: 2000,
    multiline: true,
    aliases: ['product description', 'long description'],
  },
  {
    key: 'bullets',
    level: 'product',
    label: 'Bullet points',
    type: 'text',
    max: 1500,
    multiline: true,
    aliases: ['bullets', 'key features', 'features', 'highlights'],
  },
  {
    key: 'sizeChart',
    level: 'product',
    label: 'Size chart',
    type: 'text',
    max: 2000,
    multiline: true,
    aliases: ['size guide'],
  },
  {
    key: 'videoUrl',
    level: 'product',
    label: 'Video link',
    type: 'text',
    max: 500,
    aliases: ['video', 'video url'],
  },
];

export const FIELD = new Map<string, CatalogField>(CATALOG_FIELDS.map(f => [f.key, f]));
export const PRODUCT_FIELDS = CATALOG_FIELDS.filter(f => f.level === 'product');
/** What the versions keep of a SKU: not its code, which never changes, and not its stock. */
export const SKU_FIELDS = CATALOG_FIELDS.filter(f => f.level === 'sku' && f.key !== 'sku' && f.key !== 'stock');

export type FieldValue = string | number | null;
export type FieldValues = Record<string, FieldValue>;
export type Parsed = { value: FieldValue; error?: undefined } | { error: string };

/** 8, 12, 13 or 14 digits, where the last one is calculated from the others. */
export function isEan(v: string): boolean {
  if (!/^(\d{8}|\d{12,14})$/.test(v)) return false;
  const digits = [...v].reverse().map(Number);
  return digits.reduce((sum, d, i) => sum + d * (i % 2 ? 3 : 1), 0) % 10 === 0;
}

export const isHttpsLink = (v: string) => isURL(v, { protocols: ['https'], require_protocol: true });

/** GST rates that a file can hold as a fraction: Excel saves a cell that shows "18%" as 0.18. */
const FRACTIONS = new Set([0.015, 0.03, 0.05, 0.06, 0.075, 0.12, 0.18, 0.28, 0.4]);

/** Checks one value from a request, or from the cell of a file. Nothing is changed that the seller did not mean. */
export function parseField(field: CatalogField, raw: unknown, from: 'request' | 'file'): Parsed {
  if (raw === null || raw === undefined || (typeof raw === 'string' && !raw.trim()))
    return field.required ? { error: `${field.label} cannot be empty` } : { value: null };
  return field.type === 'text' ? parseText(field, raw, from) : parseNumber(field, raw, from);
}

function parseText(field: CatalogField, raw: unknown, from: 'request' | 'file'): Parsed {
  if (typeof raw !== 'string') return { error: `${field.label} is a text` };
  let value = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{Cc}\n\t]/gu, '') // PostgreSQL refuses some control characters
    .trim();
  if (!field.multiline) value = value.replace(/\s+/g, ' ');
  if (field.key === 'hsn') {
    value = value.replace(/[\s.]/g, '');
    // A code has 4, 6 or 8 digits; a spreadsheet drops the 0 that the codes of food start with.
    if (from === 'file' && /^\d{3}(\d\d){0,2}$/.test(value)) value = `0${value}`;
    if (!/^\d{4,8}$/.test(value)) return { error: 'HSN has 4 to 8 digits' };
  }
  if (field.key === 'ean') {
    value = value.replace(/[\s-]/g, '');
    if (!isEan(value)) return { error: 'This EAN is not valid. It has 8, 12, 13 or 14 digits; check each one' };
  }
  if (field.key === 'fssaiNo') {
    value = value.replace(/\s/g, '');
    if (!isFssai(value)) return { error: 'This FSSAI number is not valid. It has 14 digits and starts with 1 or 2' };
  }
  if (value.length > field.max)
    return { error: `${field.label}: at most ${field.max} characters (it has ${value.length})` };
  if (field.key === 'videoUrl' && !isHttpsLink(value)) return { error: 'The video link must start with https://' };
  return { value };
}

function parseNumber(field: CatalogField, raw: unknown, from: 'request' | 'file'): Parsed {
  let n = typeof raw === 'number' ? raw : NaN;
  if (from === 'file' && typeof raw === 'string') {
    const text = raw.replace(/₹|\brs\b\.?|\binr\b|%|\s/gi, '');
    if (/^(\d[\d,]*)?(\.\d+)?$/.test(text) && text) n = Number(text.replace(/,/g, ''));
    if (field.type === 'percent' && !raw.includes('%') && FRACTIONS.has(n)) n *= 100;
    if (field.type === 'money') n = Math.round(n * 100);
  }
  if (!Number.isFinite(n)) return { error: `${field.label} must be a number` };
  if (field.decimals) n = Number(n.toFixed(field.decimals));
  else if (!Number.isInteger(n)) return { error: `${field.label} must be a whole number` };
  const min = field.min ?? 0;
  if (n < min || n > field.max) {
    const shown = (v: number) => (field.type === 'money' ? `₹${v / 100}` : String(v));
    return { error: `${field.label} must be between ${shown(min)} and ${shown(field.max)}` };
  }
  return { value: n };
}

/** A set of values from a request; the first problem of each field. */
export function parseFields(level: CatalogField['level'], fields: Record<string, unknown> | undefined) {
  const values: FieldValues = {};
  const errors: { field: string; message: string }[] = [];
  for (const [key, raw] of Object.entries(fields ?? {})) {
    const field = FIELD.get(key);
    if (!field || field.level !== level)
      errors.push({ field: key.slice(0, 40), message: `There is no field "${key.slice(0, 40)}"` });
    else if (field.readOnly) errors.push({ field: key, message: 'The SKU cannot be changed. Add a new one instead' });
    else {
      const parsed = parseField(field, raw, 'request');
      if (parsed.error !== undefined) errors.push({ field: key, message: parsed.error });
      else values[key] = parsed.value;
    }
  }
  return { values, errors };
}

/** Selling above the MRP is not allowed in India. */
export const priceProblem = (sku: { pricePaise?: FieldValue; mrpPaise?: FieldValue }): string | null =>
  sku.pricePaise && sku.mrpPaise && sku.pricePaise > sku.mrpPaise
    ? `The selling price ₹${Number(sku.pricePaise) / 100} is above the MRP ₹${Number(sku.mrpPaise) / 100}`
    : null;

const plain = (heading: string) => heading.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const BY_HEADING = new Map(CATALOG_FIELDS.flatMap(f => [f.label, f.key, ...f.aliases].map(h => [plain(h), f.key])));

/** Which field each column of a file is; null: none we know. A field is used once, for its first column. */
export function guessColumns(headings: string[]): (string | null)[] {
  const used = new Set<string>();
  return headings.map(heading => {
    const key = BY_HEADING.get(plain(heading));
    if (!key || used.has(key)) return null;
    used.add(key);
    return key;
  });
}
