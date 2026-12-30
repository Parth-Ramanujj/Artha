import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CHANGE_LABEL, FIELD_HELP_LABEL, FIELD_LABEL } from './labels.ts';
import { EMPTY, changesOf, isDirty, placeErrors, savedTexts } from './draft.ts';
import { problemsCsv, problemsOf } from './report.ts';
import type { CatalogField, FormProduct } from './types.ts';

const field = (key: string, level: CatalogField['level'], type: CatalogField['type'] = 'text'): CatalogField => ({
  key,
  level,
  type,
  label: key,
  max: 1000,
});
const FIELDS = [
  field('sku', 'sku'),
  field('pricePaise', 'sku', 'money'),
  field('stock', 'sku', 'number'),
  field('name', 'product'),
  field('bullets', 'product'),
  field('gstRate', 'product', 'percent'),
];
const PRODUCT: FormProduct = {
  id: 'p1',
  name: 'Kurti',
  status: 'active',
  bullets: 'Soft | Washable',
  gstRate: 5,
  skus: [
    { id: 's1', sku: 'K-M', pricePaise: 118050, stock: 4, stockTotal: 4 },
    { id: 's2', sku: 'K-L', pricePaise: null, stock: 0, stockTotal: 0 },
  ],
};
const saved = savedTexts(FIELDS, PRODUCT);
const changes = (draft: Partial<typeof EMPTY>) => changesOf(FIELDS, saved, { ...EMPTY, ...draft }, ['s1', 's2']);

test('the labels to translate and the help are those of the fields of the API', () => {
  const api = readFileSync(
    new URL('../../../../../../src/modules/seller-hub/catalog/catalog-fields.ts', import.meta.url),
    'utf8',
  );
  const list = api.slice(api.indexOf('CATALOG_FIELDS: CatalogField[] = ['), api.indexOf('export const FIELD ='));
  assert.deepEqual(
    FIELD_LABEL,
    [...list.matchAll(/label: '([^']+)'/g)].map(m => m[1]),
  );
  for (const key of Object.keys(FIELD_HELP_LABEL)) assert.ok(list.includes(`key: '${key}'`), key);
  const service = readFileSync(
    new URL('../../../../../../src/modules/seller-hub/catalog/seller-products.service.ts', import.meta.url),
    'utf8',
  );
  assert.deepEqual(
    [...service.matchAll(/productChange\(\s*'\w+',\s*'([^']+)'/g)].map(m => m[1]),
    CHANGE_LABEL,
  );
});

test('an untouched product has nothing to save, though its bullet points are shown another way', () => {
  assert.equal(saved.bullets, 'Soft\nWashable');
  assert.equal(saved['s1.pricePaise'], '1180.50');
  assert.equal(isDirty(saved, EMPTY, false), false);
  assert.equal(isDirty(saved, { ...EMPTY, texts: { name: 'Kurti' } }, false), false);
  assert.deepEqual(changes({ texts: { name: 'Kurti' } }).body, {});
});

test('a new product is only unsaved once something was typed or a second row was added', () => {
  assert.equal(isDirty({}, { ...EMPTY, added: ['new-0'] }, true), false);
  assert.equal(isDirty({}, { ...EMPTY, added: ['new-0', 'new-1'] }, true), true);
  assert.equal(isDirty({}, { ...EMPTY, added: ['new-0'], texts: { 'new-0.sku': 'A' } }, true), true);
});

test('only what changed is sent: money as paise, an emptied field as null, bullet points in one text', () => {
  const { body, wrong } = changes({
    texts: { bullets: 'Soft\n\n Cotton ', gstRate: '', 's1.pricePaise': '₹1,199.5', 's2.stock': '1,200' },
  });
  assert.deepEqual(wrong, {});
  assert.deepEqual(body, {
    fields: { bullets: 'Soft|Cotton', gstRate: null },
    skus: [
      { id: 's1', fields: { pricePaise: 119950 } },
      { id: 's2', fields: { stock: 1200 } },
    ],
  });
});

test('new and deleted SKUs, and nothing about a row that goes', () => {
  const { body } = changes({
    texts: { 's2.stock': '9', 'new-1.sku': '  K  XL ', 'new-1.pricePaise': '99' },
    added: ['new-1'],
    removed: ['s2'],
  });
  assert.deepEqual(body, { addSkus: [{ sku: 'K XL', fields: { pricePaise: 9900 } }], removeSkuIds: ['s2'] });
});

test('a text that is no number and a row without a SKU are found before anything is sent', () => {
  const { wrong } = changes({ texts: { gstRate: 'five', 's1.pricePaise': '-5' }, added: ['new-1'] });
  assert.deepEqual(wrong, { gstRate: 'number', 's1.pricePaise': 'number', 'new-1.sku': 'sku' });
});

test('an error of the API goes to its field; one without a place is kept', () => {
  const at = (sku: string | null, name: string | null, message: string) => ({ sku, field: name, message });
  assert.deepEqual(
    placeErrors(
      [
        at(null, 'name', 'a'),
        at('K-M', 'pricePaise', 'b'),
        at('K-M', 'pricePaise', 'b2'),
        at('gone', 'stock', 'c'),
        at(null, null, 'd'),
      ],
      FIELDS,
      new Map([['K-M', 's1']]),
    ),
    { marks: { name: 'a', 's1.pricePaise': 'b' }, rest: ['c', 'd'] },
  );
});

test('the list of errors has unknown SKUs too, in the order of the file, and no formula', () => {
  const problems = problemsOf(
    {
      rows: 3,
      updated: 0,
      unchanged: 0,
      created: 0,
      unknown: [{ row: 4, sku: '=A1' }],
      errors: [
        { row: 2, column: 'Price', message: 'It is "x", not a number' },
        { row: 5, column: null, message: 'Late' },
      ],
    },
    sku => `${sku} is not in the catalog`,
  );
  assert.equal(
    problemsCsv(['Row', 'Column', 'Reason'], problems),
    '\uFEFFRow,Column,Reason\r\n2,Price,"It is ""x"", not a number"\r\n4,SKU,\'=A1 is not in the catalog\r\n5,,Late',
  );
});
