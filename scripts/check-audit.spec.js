/**
 * Unit tests for scripts/check-audit.js (node:test — no jest, no deps).
 * Run: `npm run test:scripts`.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { judge } = require('./check-audit.js');

const advisory = (id, severity) => ({
  name: 'pkg',
  title: 'title',
  severity,
  url: `https://github.com/advisories/${id}`,
});

test('only a high or critical advisory that is not reviewed is open', () => {
  const report = {
    vulnerabilities: {
      a: { via: [advisory('GHSA-new', 'high'), advisory('GHSA-known', 'critical'), 'b'] },
      b: { via: [advisory('GHSA-moderate', 'moderate'), advisory('GHSA-new', 'high')] },
    },
  };
  const { open, accepted, stale } = judge(report, { 'GHSA-known': 'no fixed version' });
  assert.equal(open.length, 1);
  assert.match(open[0], /GHSA-new/);
  assert.equal(accepted.length, 1);
  assert.match(accepted[0], /GHSA-known.*no fixed version/);
  assert.deepEqual(stale, []);
});

test('a reviewed advisory that is no longer reported is stale', () => {
  assert.deepEqual(judge({ vulnerabilities: {} }, { 'GHSA-gone': 'reason' }), {
    open: [],
    accepted: [],
    stale: ['GHSA-gone'],
  });
});
