import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentRules, segmentTags } from './segmentRules.ts';

test('segmentTags reads only a real tag list', () => {
  assert.deepEqual(segmentTags({ tags: ['vip', ' ', 5] }), ['vip']);
  assert.deepEqual(segmentTags({ tags: 'vip' }), []);
  assert.deepEqual(segmentTags(null), []);
});

test('segmentRules keeps usable API rules and drops what the server would refuse', () => {
  assert.deepEqual(segmentRules({ tags: ['old'], hasEmail: true, nameContains: 'Ra' }, ['vip']), {
    tags: ['vip'],
    hasEmail: true,
    nameContains: 'Ra',
  });
  assert.equal(segmentRules({ tags: 'vip', tag: ['x'], hasEmail: false, nameContains: '' }, []), null);
  assert.equal(segmentRules(undefined, []), null);
});
