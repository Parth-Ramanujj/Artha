import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_EDITS,
  lostCells,
  problemsOf,
  savable,
  saveParts,
  sheetReducer,
  withSaved,
  type SheetAction,
  type SheetState,
} from './gridEdits.ts';
import type { CatalogRow, CellChange, Edits } from './types';

const change = (productId: string, cell: string, value: string | number | null, error?: string): CellChange => ({
  productId,
  cell,
  edit: error ? { value: null, text: String(value), error } : { value },
});
const run = (...actions: SheetAction[]) => actions.reduce(sheetReducer, NO_EDITS);
const type = (...changes: CellChange[]): SheetAction => ({ type: 'change', changes });
const values = (state: SheetState) =>
  Object.fromEntries(
    [...state.edits].map(([id, cells]) => [
      id,
      Object.fromEntries(Object.entries(cells).map(([k, e]) => [k, e.value])),
    ]),
  );

test('undo and redo go step by step, a paste is one step, and going back to the start leaves nothing to save', () => {
  const pasted = run(type(change('p', 'name', 'A')), type(change('p', 'name', 'B'), change('q', 'mrpPaise 1', 500)));
  assert.deepEqual(values(pasted), { p: { name: 'B' }, q: { 'mrpPaise 1': 500 } });
  const once = sheetReducer(pasted, { type: 'undo' });
  assert.deepEqual(values(once), { p: { name: 'A' } });
  const twice = sheetReducer(once, { type: 'undo' });
  assert.equal(twice.edits.size, 0);
  assert.equal(sheetReducer(twice, { type: 'undo' }), twice);
  const again = sheetReducer(sheetReducer(twice, { type: 'redo' }), { type: 'redo' });
  assert.deepEqual(values(again), values(pasted));
  assert.equal(sheetReducer(once, type(change('p', 'brand', 'X'))).redo.length, 0);
});

test('the same value again is not a step', () => {
  const state = run(type(change('p', 'name', 'A')));
  assert.equal(sheetReducer(state, type(change('p', 'name', 'A'))), state);
});

test('after a save only what was sent is clean; a refused product keeps its edits, its undo and the reason', () => {
  const sent = run(type(change('p', 'name', 'A'), change('q', 'pricePaise 1', 900)), type(change('p', 'brand', 'X')));
  const typedMeanwhile = sheetReducer(sent, type(change('p', 'brand', 'Y')));
  const saved: Edits = new Map([['p', sent.edits.get('p')!]]);
  const errors = [{ productId: 'q', skuId: '1', field: 'pricePaise', message: 'Above the MRP' }];
  const after = sheetReducer(typedMeanwhile, { type: 'saved', saved, errors, rows: [] });
  assert.deepEqual(values(after), { p: { brand: 'Y' }, q: { 'pricePaise 1': 900 } });
  assert.deepEqual(problemsOf(after), [{ productId: 'q', cell: 'pricePaise 1', message: 'Above the MRP' }]);
  // The step holds only what was not saved: undo must not bring back a value from before the save.
  const undone = sheetReducer(after, { type: 'undo' });
  assert.deepEqual(values(undone), { p: { brand: 'Y' } });
  assert.deepEqual(problemsOf(undone), []);
});

test('changing a refused product takes its marks away', () => {
  const errors = [{ productId: 'p', skuId: null, field: 'hsn', message: 'HSN has 4 to 8 digits' }];
  const refused = sheetReducer(run(type(change('p', 'hsn', '1'))), {
    type: 'saved',
    saved: new Map(),
    errors,
    rows: [],
  });
  assert.equal(problemsOf(refused).length, 1);
  assert.equal(problemsOf(sheetReducer(refused, type(change('p', 'hsn', '6109')))).length, 0);
});

test('undone while the save ran: the old value is what is not saved, and nothing is wrong with a refused one', () => {
  const row = { id: '1', productId: 'p', sku: 'K', name: 'Old', photos: 0, stock: 5, stockTotal: 5 };
  const sent = run(type(change('p', 'name', 'New'), change('p', 'stock 1', 7), change('q', 'hsn', '1')));
  const after = sheetReducer(sheetReducer(sent, { type: 'undo' }), {
    type: 'saved',
    saved: new Map([['p', sent.edits.get('p')!]]),
    errors: [{ productId: 'q', skuId: null, field: 'hsn', message: 'HSN has 4 to 8 digits' }],
    rows: [row],
  });
  assert.deepEqual(values(after), { p: { name: 'Old', 'stock 1': 5 } });
  assert.equal(after.refused.size, 0);
});

test('a cell that cannot be read stops only its own product', () => {
  const { edits } = run(
    type(change('p', 'mrpPaise 1', 'ask', 'No amount'), change('p', 'name', 'A'), change('q', 'name', 'B')),
  );
  assert.deepEqual([...savable(edits).keys()], ['q']);
});

test('a save sends only the changed fields, and never more rows than the limit or half a product', () => {
  const { edits } = run(
    type(
      change('p', 'name', 'A'),
      change('p', 'mrpPaise 1', 500),
      change('p', 'stock 1', 3),
      change('p', 'stock 2', 4),
      change('q', 'name', 'B'),
      change('r', 'stock 5', 1),
      change('r', 'stock 6', 1),
    ),
  );
  assert.deepEqual(saveParts(edits, 3), [
    [
      {
        productId: 'p',
        fields: { name: 'A' },
        skus: [
          { id: '1', fields: { mrpPaise: 500, stock: 3 } },
          { id: '2', fields: { stock: 4 } },
        ],
      },
      { productId: 'q', fields: { name: 'B' } },
    ],
    [
      {
        productId: 'r',
        skus: [
          { id: '5', fields: { stock: 1 } },
          { id: '6', fields: { stock: 1 } },
        ],
      },
    ],
  ]);
  assert.deepEqual(saveParts(new Map()), []);
});

test('saved values show at once: a field of the product on all its rows, stock also in the total', () => {
  const row = (id: string): CatalogRow => ({
    id,
    productId: 'p',
    sku: id,
    name: 'Old',
    photos: 0,
    stock: 5,
    stockTotal: 8,
  });
  const other = { ...row('3'), productId: 'q' };
  const { edits } = run(type(change('p', 'name', 'New'), change('p', 'stock 1', 7)));
  const next = withSaved([row('1'), row('2'), other], edits);
  assert.deepEqual([next[0].name, next[0].stock, next[0].stockTotal], ['New', 7, 10]);
  assert.deepEqual([next[1].name, next[1].stock, next[1].stockTotal], ['New', 5, 8]);
  assert.equal(next[2], other);
});

test('edits of a product or a SKU that is gone are found and forgotten, also by undo', () => {
  const state = run(type(change('p', 'name', 'A'), change('p', 'stock 2', 1), change('q', 'name', 'B')));
  const lost = lostCells(state.edits, new Set(['p', '1']));
  assert.deepEqual(lost, [
    { productId: 'p', cell: 'stock 2' },
    { productId: 'q', cell: 'name' },
  ]);
  const left = sheetReducer(state, { type: 'forget', lost });
  assert.deepEqual(values(left), { p: { name: 'A' } });
  assert.equal(sheetReducer(sheetReducer(left, { type: 'undo' }), { type: 'redo' }).edits.size, 1);
});
