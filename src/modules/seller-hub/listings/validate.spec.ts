import type { CatalogItem } from '../catalog/seller-catalog-reader.service';
import type { MappingColumn } from '../entities/seller-listing.entity';
import type { SellerPlatform } from '../entities/seller-platform.entity';
import type { ProductImage, SellerProduct } from '../entities/seller-product.entity';
import { DEFAULT_PRICING } from '../entities/seller-settings.entity';
import type { SellerSku } from '../entities/seller-sku.entity';
import { SEED_PLATFORMS } from '../seller-platforms';
import type { ImageRules, ListingRules } from '../seller-rules';
import { cellsOf, checkListing, prepareMarket } from './validate';

const photo = (over: Partial<ProductImage> = {}): ProductImage => ({
  id: 'i',
  key: 'seller-media/biz-a/biz-a_abc.jpg',
  url: null,
  width: 1500,
  height: 1500,
  bytes: 200_000,
  format: 'jpeg',
  whitePct: 100,
  alt: null,
  ...over,
});
const item = (product: Partial<SellerProduct> = {}, sku: Partial<SellerSku> = {}): CatalogItem => ({
  product: {
    id: 'p1',
    name: 'Cotton shirt',
    category: 'Shirts',
    title: null,
    description: null,
    bullets: null,
    hsn: '6205',
    gstRate: 5,
    weightG: 250,
    fssaiNo: null,
    shelfLifeDays: null,
    images: [photo()],
    ...product,
  } as SellerProduct,
  sku: { id: 's1', sku: 'SHIRT-M', ean: null, mrpPaise: 99_900, pricePaise: 49_900, stock: 7, ...sku } as SellerSku,
});
const market = (
  id = 'jiomart',
  rules: { listing?: Partial<ListingRules>; image?: Partial<ImageRules> } = {},
  mapping: { categories?: Record<string, string>; columns?: Partial<MappingColumn>[] } | null = {
    categories: { Shirts: 'Men > Shirts' },
  },
) => {
  const seed = SEED_PLATFORMS.find(p => p.id === id)!;
  const platform = {
    ...seed,
    listingRules: { ...seed.listingRules, ...rules.listing },
    imageRules: { ...seed.imageRules, ...rules.image },
  };
  return prepareMarket(
    platform as unknown as SellerPlatform,
    mapping && {
      categories: mapping.categories ?? {},
      columns: (mapping.columns ?? []).map(c => ({
        name: 'X',
        field: null,
        fixed: null,
        required: false,
        values: {},
        ...c,
      })),
    },
    DEFAULT_PRICING,
    'https://artha.test',
  );
};
const problems = (...args: Parameters<typeof checkListing>) =>
  checkListing(...args).problems.map(p => `${p.code} > ${p.fixIn}`);

describe('checkListing', () => {
  it('finds nothing wrong with a complete product', () => {
    expect(problems(market(), item(), null)).toEqual([]);
  });

  it.each([
    ['a title over the usual 150', {}, { title: 'a'.repeat(151) }, {}, ['title_long > listing']],
    ['a description over 2,000', {}, { description: 'a'.repeat(2001) }, {}, ['description_long > catalog']],
    ['more than 5 bullet points', {}, { bullets: 'a|b|c|d|e|f' }, {}, ['bullets_many > catalog']],
    [
      'no photo; an entry without a file is no photo',
      {},
      { images: [photo({ key: null })] },
      {},
      ['photos_few > images'],
    ],
    ['a price above the MRP', {}, {}, { pricePaise: 99_901 }, ['price_over_mrp > catalog']],
    ['no price', {}, {}, { pricePaise: null }, ['price_missing > catalog']],
    ['no HSN', {}, { hsn: null }, {}, ['hsn_missing > catalog']],
    ['no GST %, but 0% is one', {}, { gstRate: null }, {}, ['gst_missing > catalog']],
    ['no weight', {}, { weightG: null }, {}, ['weight_missing > catalog']],
    ['no EAN where it is asked', { eanRequired: true }, {}, {}, ['ean_missing > catalog']],
    ['food without an FSSAI number', {}, { shelfLifeDays: 90 }, {}, ['fssai_missing > catalog']],
    [
      'a refused word in each text',
      {},
      { title: 'Best shirt', bullets: 'Soft|Guaranteed', description: '100%  Original' },
      {},
      ['banned_word > listing', 'banned_word > catalog', 'banned_word > catalog'],
    ],
  ])('finds %s', (_what, listing, product, sku, found) => {
    expect(problems(market('jiomart', { listing }), item(product, sku), null)).toEqual(found);
  });

  it('accepts exactly the limit', () => {
    const full = { title: 'a'.repeat(150), description: 'a'.repeat(2000), bullets: 'a|b| |c|d|e', gstRate: 0 };
    expect(problems(market(), item(full, { pricePaise: 99_900 }), null)).toEqual([]);
  });

  it('uses the limits of each marketplace, as they are now', () => {
    const long = item({ title: 'a'.repeat(110) });
    expect(problems(market('meesho'), long, null)).toEqual(['title_long > listing']);
    expect(problems(market('meesho', { listing: { titleMax: 120 } }), long, null)).toEqual([]);
    expect(problems(market('etsy'), item({ hsn: null, gstRate: null }), null)).toEqual([]);
    expect(problems(market('myntra'), item(), null)).toEqual(['photos_few > images']);
  });

  it('looks for refused words as whole words, in every script', () => {
    const banned = (title: string, words?: string[]) =>
      problems(market('jiomart', words && { listing: { bannedWords: words } }), item({ title }), null).length;
    expect(banned('Best cotton shirt')).toBe(1);
    expect(banned('Bestseller shirt')).toBe(0);
    expect(banned('શર્ટ BEST, સુતરાઉ')).toBe(1);
    expect(banned('सबसे अच्छा शर्ट', ['अच्छा'])).toBe(1);
    expect(banned('સર્વશ્રેષ્ઠ શર્ટ', ['શ્રેષ્ઠ'])).toBe(0);
  });

  it('checks the title and price of this marketplace instead of the catalog, and says where they are', () => {
    const own = { title: 'Best shirt', pricePaise: 100_000 };
    const check = checkListing(market(), item({ title: 'a'.repeat(151) }), own);
    expect([check.title, check.pricePaise]).toEqual(['Best shirt', 100_000]);
    expect(check.problems.map(p => `${p.code} > ${p.fixIn}`)).toEqual([
      'banned_word > listing',
      'price_over_mrp > listing',
    ]);
  });

  it('only warns about photos that are too many or do not fit', () => {
    const images = [photo(), ...Array.from({ length: 6 }, () => photo({ width: 300 }))];
    const check = checkListing(market('meesho'), item({ images }), null);
    expect(check.problems).toEqual([]);
    expect(check.warnings.map(w => w.message)).toEqual([
      'Meesho takes 6 photos: only the first 6 are sent',
      '5 of the photos do not have the size, shape or background Meesho asks for',
    ]);
  });

  it('asks for the category of the marketplace, except when its own columns have none', () => {
    expect(checkListing(market('meesho', {}, null), item(), null)).toMatchObject({
      problems: [{ message: 'Choose the Meesho category for "Shirts"', fixIn: 'mapping' }],
      warnings: [],
    });
    expect(problems(market('meesho', {}, null), item({ category: null }), null)).toEqual([
      'category_missing > catalog',
    ]);
    const uses = { columns: [{ name: 'Category', field: 'category' }] };
    expect(problems(market('meesho', {}, uses), item(), null)).toEqual(['category_unmapped > mapping']);
    expect(problems(market('meesho', {}, { categories: { Mugs: 'Kitchen' } }), item(), null)).toEqual([
      'category_unmapped > mapping',
    ]);
    expect(problems(market('meesho', {}, uses), item({ category: null }), null)).toEqual([
      'category_missing > catalog',
    ]);
    expect(
      problems(market('meesho', {}, { ...uses, categories: { ' SHIRTS ': 'Men > Shirts' } }), item(), null),
    ).toEqual([]);
    const columns = [{ name: 'SKU', field: 'sku' }];
    for (const categories of [undefined, { Mugs: 'Kitchen' }])
      expect(problems(market('meesho', {}, { columns, categories }), item(), null)).toEqual([]);
  });

  it('says whether an empty required column is fixed in the mapping, the catalog or the photos', () => {
    const columns = [
      { name: 'Occasion', required: true },
      { name: 'Material*', field: 'material', required: true },
      { name: 'Image 2', field: 'image2', required: true },
      { name: 'HSN', field: 'hsn', required: true },
      { name: 'Colour', field: 'color', fixed: 'Multi', required: true },
    ];
    expect(problems(market('jiomart', {}, { columns }), item({ hsn: null }), null)).toEqual([
      'hsn_missing > catalog', // and not a second time for its column
      'column_empty > mapping',
      'column_empty > catalog',
      'column_empty > images',
    ]);
  });
});

describe('cellsOf', () => {
  it('writes the words of the marketplace, rupees, and only the photos it takes', () => {
    const columns: Partial<MappingColumn>[] = [
      { field: 'category' },
      { field: 'gstRate', values: { '5': 'GST_5' } },
      { field: 'color', fixed: 'NA', values: { NAVY: 'Blue' } },
      { field: 'size', fixed: 'Free size' },
      { field: 'price' },
      { field: 'weightKg' },
      { field: 'image1' },
      { field: 'image2' },
      { fixed: 'New' },
    ];
    const m = market('jiomart', { image: { maxPhotos: 1 } }, { columns, categories: { Shirts: 'Men > Shirts' } });
    const images = [photo(), photo({ key: null, url: 'https://shop.test/2.jpg' })];
    expect(cellsOf(m, item({ images }, { color: 'navy', size: null }), null)).toEqual([
      'Men > Shirts',
      'GST_5',
      'Blue',
      'Free size',
      499,
      0.25,
      'https://artha.test/api/seller-media/biz-a_abc.jpg',
      null,
      'New',
    ]);
  });
});
