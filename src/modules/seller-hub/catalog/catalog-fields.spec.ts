import { SellerProduct } from '../entities/seller-product.entity';
import { SellerSku } from '../entities/seller-sku.entity';
import { getMetadataArgsStorage } from 'typeorm';
import { CATALOG_FIELDS, FIELD, guessColumns, isEan, parseField, parseFields, priceProblem } from './catalog-fields';

const read = (key: string, raw: unknown, from: 'request' | 'file' = 'file') => {
  const parsed = parseField(FIELD.get(key)!, raw, from);
  return parsed.error ?? parsed.value;
};

describe('The fields of the catalog', () => {
  it('has the limits a marketplace expects, and never more than the database keeps', () => {
    const max = (...keys: string[]) => keys.map(k => FIELD.get(k)!.max);
    expect(max('name', 'brand', 'title', 'keywords', 'description', 'bullets')).toEqual([
      120, 60, 200, 500, 2000, 1500,
    ]);
    expect(max('manufacturer', 'packer', 'importer')).toEqual([300, 300, 300]);

    const columns = getMetadataArgsStorage().columns.filter(c => c.target === SellerProduct || c.target === SellerSku);
    for (const { key, level, type, max: limit } of CATALOG_FIELDS) {
      const column = columns.find(
        c => c.propertyName === key && (c.target === SellerProduct) === (level === 'product'),
      );
      expect([key, column === undefined]).toEqual([key, false]);
      if (type === 'text') expect([key, limit <= Number(column!.options.length)]).toEqual([key, true]);
    }
    const notFields = ['id', 'businessId', 'productId', 'images', 'status', 'sortOrder', 'createdAt', 'updatedAt'];
    expect(columns.filter(c => !FIELD.has(c.propertyName) && !notFields.includes(c.propertyName))).toEqual([]);
  });

  it('guesses the columns of a file from what sellers and marketplaces call them', () => {
    expect(
      guessColumns(['Seller SKU', 'HSN Code', 'GST Rate', 'Qty', 'Selling Price (₹)', 'MRP', 'Notes', 'SKU']),
    ).toEqual(['sku', 'hsn', 'gstRate', 'stock', 'pricePaise', 'mrpPaise', null, null]);
    expect(guessColumns(CATALOG_FIELDS.map(f => f.label))).toEqual(CATALOG_FIELDS.map(f => f.key));
  });

  it('reads rupees, percent and numbers as people write them in a file', () => {
    expect(['1,299', '₹ 1,299.50', 'Rs. 99', '499.99999999999994', '.5'].map(v => read('pricePaise', v))).toEqual([
      129900, 129950, 9900, 50000, 50,
    ]);
    expect(['18', '18%', '0.25', '0.18', '0.05', '0.18%'].map(v => read('gstRate', v))).toEqual([
      18, 18, 0.25, 18, 5, 0.18,
    ]);
    expect(read('weightG', '250.0')).toBe(250);
    expect(read('weightG', '250.5')).toMatch('whole number');
    for (const wrong of ['1.299,00', '-5', '12 pcs', '1e3'])
      expect(read('pricePaise', wrong)).toMatch('must be a number');
    expect(read('gstRate', '101')).toMatch('between 0 and 100');
  });

  it('takes whole paise and real numbers from a request, and nothing else', () => {
    expect(read('pricePaise', 49900, 'request')).toBe(49900);
    expect(read('pricePaise', 499.5, 'request')).toMatch('whole number');
    expect(read('pricePaise', '499', 'request')).toMatch('must be a number');
    expect(read('name', 5, 'request')).toMatch('is a text');
    expect(read('brand', '  ', 'request')).toBeNull();
    expect(read('name', '', 'request')).toMatch('cannot be empty');
    expect(read('stock', null, 'request')).toMatch('cannot be empty');
  });

  it('checks HSN, EAN, FSSAI and links', () => {
    expect(['6109', '6109.10.00', '610910001', '610'].map(v => read('hsn', v, 'request'))).toEqual([
      '6109',
      '61091000',
      'HSN has 4 to 8 digits',
      'HSN has 4 to 8 digits',
    ]);
    // Excel drops the first 0 of the codes for food: 0902 tea, 04090000 honey.
    expect(['902', '4090000', '61091000'].map(v => read('hsn', v))).toEqual(['0902', '04090000', '61091000']);

    expect(['8901030865275', '96385074', '036000291452', '10012345678902'].map(isEan)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(['8901030865276', '8901030856275', '890103086527', '1234567890'].map(isEan)).toEqual(Array(4).fill(false));
    expect(read('ean', '8.90103E+12')).toMatch('not valid');

    expect(read('fssaiNo', '10012345000123')).toBe('10012345000123');
    expect(read('fssaiNo', '30012345000123')).toMatch('not valid');
    expect(read('videoUrl', 'http://x.in/a.mp4')).toMatch('https://');
    expect(read('videoUrl', 'javascript:alert(1)')).toMatch('https://');
  });

  it('keeps line breaks only where they belong, and drops what a database refuses', () => {
    expect(read('name', ' Blue\n  shirt\u0000 ')).toBe('Blue shirt');
    expect(read('description', 'One\r\nTwo\u0000')).toBe('One\nTwo');
    expect(read('name', 'x'.repeat(121))).toBe('Product name: at most 120 characters (it has 121)');
  });

  it('refuses a field that does not exist, belongs to the other level, or is the SKU', () => {
    const { values, errors } = parseFields('product', {
      name: 'A',
      color: 'Red',
      businessId: 'x',
      images: [],
      sku: 'B',
    });
    expect(values).toEqual({ name: 'A' });
    expect(errors.map(e => e.field)).toEqual(['color', 'businessId', 'images', 'sku']);
    expect(parseFields('sku', { sku: 'B' }).errors[0].message).toMatch('cannot be changed');
  });

  it('says when a price is above the MRP', () => {
    expect(priceProblem({ pricePaise: 50001, mrpPaise: 50000 })).toMatch('₹500.01 is above the MRP ₹500');
    expect(priceProblem({ pricePaise: 50000, mrpPaise: 50000 })).toBeNull();
    expect(priceProblem({ pricePaise: 50000, mrpPaise: null })).toBeNull();
  });
});
