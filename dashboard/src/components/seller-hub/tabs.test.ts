import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DASHBOARD = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (...path: string[]) => readFileSync(join(DASHBOARD, ...path), 'utf8');

test('the areas of the page are the areas of the API, in its order', () => {
  const api = read('..', 'src', 'modules', 'seller-hub', 'team', 'seller-roles.ts');
  const list = api.slice(api.indexOf('SELLER_AREAS = ['), api.indexOf('] as const'));
  const page = read('src', 'components', 'seller-hub', 'hub.ts');
  const type = page.slice(page.indexOf('type SellerArea ='), page.indexOf('export type SellerRole'));
  const words = (text: string) => [...text.matchAll(/'(\w+)'/g)].map(m => m[1]);
  assert.ok(words(list).length > 5);
  assert.deepEqual(words(type), words(list));
});
