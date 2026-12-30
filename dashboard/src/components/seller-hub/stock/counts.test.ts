import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellOf, changesOf, countOf, isFound, issueOf } from './counts.ts';
import type { StockItem } from './types.ts';

const item = (skuId: string, patch: Partial<StockItem> = {}): StockItem => ({
  skuId,
  sku: skuId.toUpperCase(),
  name: 'Blue kurta',
  color: null,
  size: null,
  packSize: null,
  total: 12,
  main: 10,
  byWarehouse: { surat: 2 },
  lowStockAt: null,
  low: false,
  ...patch,
});
const stock = { warehouses: [{ id: 'surat', name: 'Surat', pincode: null }], items: [item('a'), item('b')] };

test('only whole numbers from 0 are a count, never a part of what was typed', () => {
  assert.equal(countOf('1,200'), 1200);
  assert.equal(countOf(' 0 '), 0);
  for (const text of ['', '-5', '1.5', '12a', '10000001']) assert.equal(countOf(text), null, text);
});

test('saves only counts that differ, and names the SKUs with a wrong one', () => {
  const { changes, wrong } = changesOf(
    {
      [cellOf('', 'a')]: '10', // as it is
      [cellOf('surat', 'a')]: '0',
      [cellOf('', 'b')]: 'ten',
      [cellOf('', 'gone')]: '4',
      [cellOf('closed', 'b')]: '4',
    },
    stock,
  );
  assert.deepEqual(
    changes.map(({ warehouseId, skuId, qty }) => ({ warehouseId, skuId, qty })),
    [{ warehouseId: 'surat', skuId: 'a', qty: 0 }],
  );
  assert.deepEqual(wrong, ['B']);
});

test('a SKU is low or empty, not both', () => {
  assert.equal(issueOf(item('a', { total: 0, low: true })), 'out');
  assert.equal(issueOf(item('a', { total: 3, lowStockAt: 5, low: true })), 'low');
  assert.equal(issueOf(item('a')), null);
});

test('finds by a part of the SKU or the name', () => {
  assert.equal(isFound(item('kur-1'), 'KUR'), true);
  assert.equal(isFound(item('kur-1'), ' kurta '), true);
  assert.equal(isFound(item('kur-1'), 'saree'), false);
});
