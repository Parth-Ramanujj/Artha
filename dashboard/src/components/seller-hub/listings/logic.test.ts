import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  columnForm,
  columnProblem,
  emptyRequired,
  listingChanges,
  listingForm,
  mappingBody,
  mappingForm,
  newColumn,
  priceError,
} from './logic.ts';
import type { ListingRow, Mapping } from './types.ts';

const row = (patch: Partial<ListingRow> = {}) =>
  ({
    state: 'problems',
    reason: null,
    ownTitle: null,
    ownPricePaise: null,
    channelListingId: null,
    ...patch,
  }) as ListingRow;

test('the window of a SKU sends only what was changed, in paise', () => {
  const before = listingForm(row({ ownPricePaise: 118050 }));
  assert.equal(before.price, '1180.50');
  assert.equal(before.status, 'draft');
  assert.deepEqual(listingChanges(before, before), {});
  assert.deepEqual(listingChanges(before, { ...before, price: '₹1,180.5' }), {});
  assert.deepEqual(listingChanges(before, { ...before, price: '', title: ' Red kurti ' }), {
    title: 'Red kurti',
    pricePaise: null,
  });
});

test('a reason goes with its status, and a status that did not change is not sent', () => {
  const refused = listingForm(row({ state: 'rejected', reason: 'Blurred photo' }));
  assert.deepEqual(listingChanges(refused, { ...refused, reason: 'No size chart' }), {
    status: 'rejected',
    reason: 'No size chart',
  });
  assert.deepEqual(listingChanges(refused, { ...refused, status: 'live' }), { status: 'live', reason: null });
  const sent = listingForm(row({ state: 'submitted' }));
  assert.deepEqual(listingChanges(sent, { ...sent, reason: 'typed, then set back to Sent' }), {});
});

test('a price must be an amount and not above the MRP', () => {
  assert.equal(priceError('', 50000), null);
  assert.equal(priceError('500', 50000), null);
  assert.equal(priceError('500.01', 50000), 'mrp');
  assert.equal(priceError('9999', null), null);
  assert.equal(priceError('0', null), 'amount');
  assert.equal(priceError('5oo', null), 'amount');
});

const mapping: Mapping = {
  categories: { kurti: 'Women > Kurtis', 'Old shoes': 'Footwear' },
  columns: [{ name: 'Colour*', field: 'color', fixed: null, required: true, values: { Red: 'RED' } }],
  sheetName: 'Template',
  headerRow: 3,
  standardColumns: [],
  fields: [],
  ownCategories: ['Bags', 'Kurti'],
};

test('categories: the missing ones first, capitals make no difference, and one that is not in the catalog stays', () => {
  const form = mappingForm(mapping);
  assert.deepEqual(form.categories, [
    { own: 'Bags', theirs: '' },
    { own: 'Kurti', theirs: 'Women > Kurtis' },
    { own: 'Old shoes', theirs: 'Footwear' },
  ]);
  assert.deepEqual(mappingBody(form).categories, { Kurti: 'Women > Kurtis', 'Old shoes': 'Footwear' });
});

test('a mapping that was not changed is sent back as it came', () => {
  const { columns, sheetName, headerRow } = mappingBody(mappingForm(mapping));
  assert.deepEqual(
    { columns, sheetName, headerRow },
    { columns: mapping.columns, sheetName: 'Template', headerRow: 3 },
  );
});

test('finds the columns that cannot be saved and those that keep every SKU out of the file', () => {
  const good = columnForm(mapping.columns[0]);
  assert.equal(columnProblem([good]), null);
  const nameless = newColumn(' ');
  assert.deepEqual(columnProblem([good, nameless]), { column: nameless });
  const twice = { ...good, words: [['Red', 'RED'] as [string, string], ['red ', 'Crimson'] as [string, string]] };
  assert.deepEqual(columnProblem([twice]), { column: twice, word: 'red' });
  const empty = { ...newColumn('Fabric*'), required: true };
  assert.deepEqual(emptyRequired([good, empty, { ...empty, fixed: 'Cotton' }]), [empty]);
});
