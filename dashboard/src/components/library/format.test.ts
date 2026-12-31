import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeTarget, isFinished } from './format.ts';

const at = '2026-11-02T04:00:00.000Z';
const once = { enabled: false, schedule: { kind: 'once' as const, at, timezone: 'UTC' }, lastRunAt: null };

test('a one-time automation is finished only when it ran at its planned time', () => {
  assert.equal(isFinished({ ...once, lastRunAt: '2026-11-02T04:00:20.000Z' }), true);
  assert.equal(isFinished(once), false); // paused before its time
  assert.equal(isFinished({ ...once, lastRunAt: '2026-11-01T04:00:00.000Z' }), false); // "Run now", then paused
  assert.equal(isFinished({ ...once, enabled: true, lastRunAt: '2026-11-02T04:00:20.000Z' }), false);
  const daily = { kind: 'daily' as const, time: '09:00', timezone: 'UTC' };
  assert.equal(isFinished({ ...once, schedule: daily, lastRunAt: at }), false);
});

test('the confirmation says where a post goes', () => {
  assert.equal(describeTarget(true, 3), 'your Status and 3 chat(s)');
  assert.equal(describeTarget(false, 1), '1 chat(s)');
  assert.equal(describeTarget(true, 0), 'your Status');
});
