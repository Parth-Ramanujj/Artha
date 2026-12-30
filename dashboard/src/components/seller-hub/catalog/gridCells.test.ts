import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { CatalogField } from './form/types';
import {
  ISSUE,
  changeOf,
  columnsOf,
  copyText,
  filterRows,
  isIssue,
  parseTable,
  pasteChanges,
  readCell,
  shownText,
} from './gridCells.ts';
import { ISSUE_LABEL } from './labels.ts';
import type { CatalogRow } from './types';

const field = (key: string, level: 'product' | 'sku', type: CatalogField['type'], more: object = {}) => ({
  key,
  level,
  label: key,
  type,
  max: 1000,
  ...more,
});
const columns = columnsOf([
  field('sku', 'sku', 'text', { required: true, readOnly: true }),
  field('name', 'product', 'text', { required: true }),
  field('mrpPaise', 'sku', 'money'),
  field('stock', 'sku', 'number', { required: true }),
  field('gstRate', 'product', 'percent', { decimals: 2 }),
  field('care', 'product', 'text', { multiline: true }),
]);
const column = (key: string) => columns.find(c => c.key === key)!;
const row = (id: string, productId: string, more: object = {}): CatalogRow => ({
  id,
  productId,
  sku: `SKU-${id}`,
  name: `Product ${productId}`,
  brand: null,
  category: null,
  photos: 1,
  mrpPaise: null,
  stock: 0,
  stockTotal: 0,
  gstRate: null,
  care: null,
  ...more,
});
const cell = (top: number, left: number) => ({ top, bottom: top, left, right: left });

test('the sheet adds the photos and the stock of all warehouses, which it cannot change', () => {
  assert.deepEqual(
    columns.map(c => c.key),
    ['sku', 'name', 'photos', 'mrpPaise', 'stock', 'stockTotal', 'gstRate', 'care'],
  );
  assert.deepEqual(
    columns.filter(c => c.readOnly).map(c => c.key),
    ['sku', 'photos', 'stockTotal'],
  );
});

test('money is typed in rupees and kept in paise', () => {
  assert.equal(readCell(column('mrpPaise'), '1,180.50').value, 118050);
  assert.equal(readCell(column('mrpPaise'), '₹499').value, 49900);
  assert.equal(readCell(column('mrpPaise'), ' ').value, null);
  assert.equal(readCell(column('mrpPaise'), 'ask').text, 'ask');
  assert.ok(readCell(column('mrpPaise'), '-5').error);
});

test('numbers: "18%" and "1,200" are read, a point only where it is allowed, and stock is never empty', () => {
  assert.equal(readCell(column('gstRate'), '18%').value, 18);
  assert.equal(readCell(column('gstRate'), '2.5').value, 2.5);
  assert.equal(readCell(column('stock'), '1,200').value, 1200);
  assert.ok(readCell(column('stock'), '1.5').error);
  assert.ok(readCell(column('stock'), '12 pcs').error);
  assert.ok(readCell(column('stock'), '').error);
});

test('a cell shows money with its sign, and what could not be read as it was typed', () => {
  const r = row('1', 'p', { mrpPaise: 118050 });
  assert.equal(shownText(r, column('mrpPaise'), undefined), '₹1,180.50');
  assert.equal(shownText(r, column('mrpPaise'), { 'mrpPaise 1': { value: null, text: 'ask', error: 'x' } }), 'ask');
  assert.equal(shownText(r, column('mrpPaise'), { 'mrpPaise 1': { value: null } }), '');
});

test('writing the saved value back is no change', () => {
  assert.equal(changeOf(row('1', 'p', { mrpPaise: 118050 }), column('mrpPaise'), '1180.5').edit, undefined);
  assert.deepEqual(changeOf(row('1', 'p'), column('name'), '  New   name ').edit, { value: 'New name' });
});

test('reads what Excel puts on the clipboard: quotes, line breaks inside a cell, empty cells', () => {
  assert.deepEqual(parseTable('a\tb\r\nc\td\r\n'), [
    ['a', 'b'],
    ['c', 'd'],
  ]);
  assert.deepEqual(parseTable('"Wash cold\nDry flat"\t"5"" pipe"\n5" pipe\t'), [
    ['Wash cold\nDry flat', '5" pipe'],
    ['5" pipe', ''],
  ]);
  assert.deepEqual(parseTable('"half'), [['"half']]);
  assert.deepEqual(parseTable('"big" shirt\tx'), [['"big" shirt', 'x']]);
  assert.deepEqual(parseTable('one'), [['one']]);
});

test('a copy comes back the same after a paste', () => {
  const rows = [row('1', 'p', { care: 'Wash "cold"\nDry\tflat', mrpPaise: 118050 }), row('2', 'q')];
  const text = copyText(rows, columns, { top: 0, bottom: 1, left: 3, right: 7 }, new Map());
  assert.deepEqual(parseTable(text), [
    ['1180.50', '0', '0', '', 'Wash "cold"\nDry\tflat'],
    ['', '0', '0', '', ''],
  ]);
});

test('a paste starts at the active cell, skips what cannot be changed, and says what did not fit', () => {
  const rows = [row('1', 'p'), row('2', 'q')];
  const { changes, readOnly, cut, filled } = pasteChanges(rows, columns, cell(1, 3), [
    ['499', '7', '99', '5'],
    ['1', '1', '1', '1'],
  ]);
  assert.deepEqual(changes, [
    { productId: 'q', cell: 'mrpPaise 2', edit: { value: 49900 } },
    { productId: 'q', cell: 'stock 2', edit: { value: 7 } },
    { productId: 'q', cell: 'gstRate', edit: { value: 5 } },
  ]);
  assert.deepEqual(
    readOnly.map(c => c.key),
    ['stockTotal'],
  );
  assert.equal(cut, true);
  assert.deepEqual(filled, { top: 1, bottom: 1, left: 3, right: 6 });
});

test('one value fills the marked block', () => {
  const rows = [row('1', 'p'), row('2', 'p'), row('3', 'q')];
  const { changes } = pasteChanges(rows, columns, { top: 0, bottom: 2, left: 3, right: 4 }, [['5']]);
  assert.equal(changes.length, 6);
  assert.ok(changes.every(c => c.edit?.value === (c.cell.startsWith('stock') ? 5 : 500)));
});

test('the rows of one product: the new value counts, two different new ones are a problem', () => {
  const rows = [row('1', 'p', { name: 'Old' }), row('2', 'p', { name: 'Old' })];
  const paste = (...names: string[]) =>
    pasteChanges(
      rows,
      columns,
      cell(0, 1),
      names.map(n => [n]),
    ).changes.map(c => c.edit);
  assert.deepEqual(paste('New', 'Old'), [{ value: 'New' }]);
  assert.deepEqual(paste('Old', 'New'), [{ value: 'New' }]);
  assert.deepEqual(paste('New', 'New'), [{ value: 'New' }]);
  assert.ok(paste('New', 'Newer')[0]!.error);
});

test('the filters find by text, category and what is missing', () => {
  const rows = [
    row('1', 'p', { brand: 'Acme', category: 'Shirts', stock: 5, stockTotal: 5, lowStockAt: 5 }),
    row('2', 'q', { shelfLifeDays: 90, fssaiNo: null, photos: 0, stockTotal: 6, lowStockAt: 5 }),
    row('3', 'q', { shelfLifeDays: null, fssaiNo: null, stockTotal: 0, lowStockAt: null }),
  ];
  const ids = (filters: object) => filterRows(rows, { q: '', category: '', issue: '', ...filters }).map(r => r.id);
  assert.deepEqual(ids({}), ['1', '2', '3']);
  assert.deepEqual(ids({ q: 'acme' }), ['1']);
  assert.deepEqual(ids({ q: 'sku-2' }), ['2']);
  assert.deepEqual(ids({ category: 'Shirts' }), ['1']);
  assert.deepEqual(ids({ issue: 'photo' }), ['2']);
  assert.deepEqual(ids({ issue: 'fssai' }), ['2']);
  assert.deepEqual(ids({ issue: 'stock' }), ['1', '3']);
  assert.deepEqual(ids({ issue: 'nonsense' }), ['1', '2', '3']);
  assert.equal(isIssue('toString'), false);
});

test('the API knows the same missing things, and every one has a column to fill it in', () => {
  const dto = readFileSync(
    new URL('../../../../../src/modules/seller-hub/catalog/catalog.dto.ts', import.meta.url),
    'utf8',
  );
  const names = /PRODUCT_ISSUES = \[([^\]]*)\]/.exec(dto)![1].match(/\w+/g);
  assert.deepEqual(Object.keys(ISSUE), names);
  assert.deepEqual(Object.keys(ISSUE_LABEL), names);
  const fields = readFileSync(
    new URL('../../../../../src/modules/seller-hub/catalog/catalog-fields.ts', import.meta.url),
    'utf8',
  );
  for (const { column: key } of Object.values(ISSUE))
    assert.ok(key === 'photos' || fields.includes(`key: '${key}'`), key);
});
