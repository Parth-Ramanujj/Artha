import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FeeRule, SellerPlatform } from '../../../types/sellerHub';
import { firstPlatforms, percent, signed, suggestedChanges, whyMissing } from './prices.ts';
import type { PriceRow, Suggestion } from './types';

const platform = (id: string, ...kinds: FeeRule['kind'][]) =>
  ({ id, feeRules: kinds.map(kind => ({ kind, value: 1 })) }) as unknown as SellerPlatform;

test('a loss has the minus before the rupee sign, and zero has none', () => {
  assert.equal(signed(-1250), '−₹12.50');
  assert.equal(signed(1250), '₹12.50');
  assert.equal(signed(-0), '₹0.00');
  assert.equal(percent(-3.26), '−3.3%');
  assert.equal(percent(20), '20%');
});

test('marketplaces whose fees are known are shown first; without one, the first three', () => {
  const ids = (list: SellerPlatform[]) => firstPlatforms(list).map(p => p.id);
  assert.deepEqual(ids([platform('a'), platform('b', 'referral', 'shipping'), platform('c', 'referral')]), ['b']);
  assert.deepEqual(ids(['a', 'b', 'c', 'd'].map(id => platform(id, 'referral'))), ['a', 'b', 'c']);
});

test('a fee without any rule is told apart from rules that do not fit the product', () => {
  assert.deepEqual(whyMissing(['commission', 'shipping', 'gst'], platform('a', 'shipping')), {
    unknown: ['commission'],
    noneFits: ['shipping'],
  });
});

test('suggested changes leave out rows without a suggestion and prices that are already right', () => {
  const row = (skuId: string, pricePaise: number | null, suggestion: number | null, belowMin = false) =>
    ({
      skuId,
      cells: [
        {
          platformId: 'meesho',
          pricePaise,
          suggestion: suggestion === null ? null : ({ pricePaise: suggestion, belowMin } satisfies Partial<Suggestion>),
        },
      ],
    }) as unknown as PriceRow;
  const rows = [row('a', 40000, 49900), row('b', 49900, 49900), row('c', 40000, null), row('d', null, 29900, true)];
  assert.deepEqual(
    suggestedChanges(rows, 'meesho').map(c => [c.skuId, c.pricePaise, c.belowMin]),
    [
      ['a', 49900, false],
      ['d', 29900, true],
    ],
  );
  assert.deepEqual(suggestedChanges(rows, 'ajio'), []);
});
