import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROLE_AREAS } from './labels.ts';

test('the table of what a role opens is the one the API enforces', async () => {
  const api = new URL('../../../../../src/modules/seller-hub/team/seller-roles.ts', import.meta.url).href;
  const server = (await import(api)) as { ROLE_AREAS: typeof ROLE_AREAS };
  assert.deepEqual(ROLE_AREAS, server.ROLE_AREAS);
});
