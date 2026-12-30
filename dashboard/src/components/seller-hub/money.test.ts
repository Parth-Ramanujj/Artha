import { test } from 'node:test';
import assert from 'node:assert/strict';
import { paiseOf, rupeesText } from './money.ts';

test('typed rupees become whole paise, without a rounding error', () => {
  assert.equal(paiseOf('1,180.50'), 118050);
  assert.equal(paiseOf('₹ 499'), 49900);
  assert.equal(paiseOf('1.15'), 115); // 1.15 * 100 = 114.99999999999999
  assert.equal(paiseOf('0.5'), 50);
  assert.equal(paiseOf(' '), null);
  for (const bad of ['-5', '1.234', '12a', '.', '1e3']) assert.ok(Number.isNaN(paiseOf(bad)), bad);
});

test('paise go back into the input as they were typed', () => {
  for (const text of ['499', '1180.50', '0.05']) assert.equal(rupeesText(paiseOf(text)), text);
  assert.equal(rupeesText(null), '');
});
