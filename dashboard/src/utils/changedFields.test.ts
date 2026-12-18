import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedFields } from './changedFields.ts';

test('changedFields keeps only what was edited, also when it was cleared', () => {
  const opened = { amount: 100, stage: 'qualified', notes: 'call back', contactId: 'c1' as string | null };
  assert.deepEqual(changedFields(opened, { ...opened, amount: 0 }), { amount: 0 });
  assert.deepEqual(changedFields(opened, { ...opened, notes: '', contactId: null }), { notes: '', contactId: null });
  assert.deepEqual(changedFields(opened, { ...opened }), {});
});
