import { guessField, LISTING_FIELDS, looksRequired, standardFields } from './listing-fields';

describe('guessField', () => {
  it.each([
    ['Seller SKU*', 'sku'],
    ['item_sku', 'sku'],
    ['Product Name (Mandatory)', 'title'],
    ['HSN Code', 'hsn'],
    ['GST Rate (%)', 'gstRate'],
    ['MRP (INR)', 'mrp'],
    ['standard_price', 'price'],
    ['bullet_point3', 'bullet3'],
    ['Weight (gms)', 'weightG'],
    ['Package Weight (in Kg)', 'weightKg'],
    ['Length (CM)', 'lengthCm'],
    ['main_image_url', 'image1'],
    ['other_image_url1', 'image2'], // Amazon counts the others from 1
    ['Image 2 URL', 'image2'],
    ['Name and address of nobody', null],
  ])('%s is %s', (heading, field) => expect(guessField(heading)).toBe(field));

  it('does not put grams and centimetres under a heading with another unit', () => {
    expect(['Weight (lbs)', 'Length (in)', 'Height (inches)', 'Shelf life (months)'].map(guessField)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('has no heading that means two fields, and never offers the cost price', () => {
    const headings = LISTING_FIELDS.flatMap(f => [...new Set(f.aliases.map(a => a.replace(/ /g, '')))]);
    expect(headings.filter((h, i) => headings.indexOf(h) !== i)).toEqual([]);
    expect(LISTING_FIELDS.filter(f => /cost/i.test(f.key + f.label))).toEqual([]);
  });
});

it('sees which headings the marketplace marks as required', () => {
  expect(['Brand*', 'Brand (Mandatory)', 'Brand', 'Brand (not required)'].map(looksRequired)).toEqual([
    true,
    true,
    false,
    false,
  ]);
});

it('has a column for every photo a marketplace takes', () => {
  const photos = (max: number) => standardFields(max).filter(f => f.key.startsWith('image')).length;
  expect([1, 9, 20].map(photos)).toEqual([1, 9, 20]);
});
