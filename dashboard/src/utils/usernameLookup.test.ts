import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UsernameLookupRow } from '../services/api';
import { splitByTier, statusColor, statusLabel } from './usernameLookup.ts';

const row = (site: string, tier: 1 | 2, status = 'Claimed'): UsernameLookupRow => ({
  tier,
  site,
  display: site,
  status,
  url: '',
  note: '',
  httpStatus: '',
});

test('splitByTier keeps Tier 1 and Tier 2 apart and in order', () => {
  const { priority, secondary } = splitByTier([row('Instagram', 1), row('GitHub', 2), row('Facebook', 1)]);
  assert.deepEqual(priority.map(r => r.site), ['Instagram', 'Facebook']);
  assert.deepEqual(secondary.map(r => r.site), ['GitHub']);
});

test('statusLabel and statusColor: unknown or blocked answers never look like found/not found', () => {
  assert.equal(statusLabel('Claimed'), 'Found');
  assert.equal(statusLabel('Manual'), 'Manual check');
  assert.equal(statusLabel('WAF'), 'Blocked');
  assert.equal(statusColor('Unknown'), statusColor('WAF'));
  assert.notEqual(statusColor('Unknown'), statusColor('Claimed'));
  assert.notEqual(statusColor('Unknown'), statusColor('Available'));
});
