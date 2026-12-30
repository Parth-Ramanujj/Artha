import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sellerChangeText } from './sellerChange.ts';

test('a Seller Hub change reads as old → new, also for a new record and a deleted one', () => {
  assert.equal(
    sellerChangeText({ record: 'details', before: { gstin: '••••F1ZV', pan: null }, after: { gstin: null, pan: '••••939F' } }),
    'details: gstin ••••F1ZV → —, pan — → ••••939F',
  );
  assert.equal(
    sellerChangeText({ record: 'paper', id: 'p1', type: 'fssai', before: null, after: { sizeBytes: 12 } }),
    'paper fssai: sizeBytes — → 12',
  );
  assert.equal(
    sellerChangeText({ record: 'application', id: 'meesho', before: { status: 'live' }, after: null }),
    'application meesho: status live → —',
  );
});
