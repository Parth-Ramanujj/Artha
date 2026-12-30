import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { FEATURE_IDS, PAGE_IDS, canManageOwnBusiness, canOpenPage, isOwnerKey, isRouteAllowed } from './features.ts';

test('dashboard FEATURE_IDS match the API feature list', () => {
  const backend = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src', 'modules', 'auth', 'features.ts'),
    'utf8',
  );
  const block = backend.slice(backend.indexOf('FEATURE_CONTROLLER_PATHS = {'), backend.indexOf('} as const satisfies'));
  const backendIds = [...block.matchAll(/^ {2}(\w+): \[/gm)].map(m => m[1]);
  assert.deepEqual([...FEATURE_IDS].sort(), backendIds.sort());
});

test('dashboard PAGE_IDS match the API page list', () => {
  const backend = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'src', 'modules', 'auth', 'features.ts'),
    'utf8',
  );
  const start = backend.indexOf('PAGE_ROUTES = {');
  const block = backend.slice(start, backend.indexOf('} as const satisfies', start));
  assert.deepEqual([...PAGE_IDS].sort(), [...block.matchAll(/^ {2}'(\/[\w-]*)':/gm)].map(m => m[1]).sort());
});

test('a key limited to pages opens those pages and nothing else, not even the dashboard or sessions', () => {
  const pages = ['/leads', '/workflows'];
  assert.deepEqual(
    PAGE_IDS.filter(p => canOpenPage(p, 'operator', pages)),
    PAGE_IDS.filter(p => pages.includes(p)),
  );
  for (const p of ['/', '/sessions', '/chats', '/logs', '/api-keys', '/meta-ads', '/nothing-here']) {
    assert.equal(canOpenPage(p, 'operator', pages), false, p);
  }
  assert.equal(canOpenPage('/ab-testing', 'operator', pages), true);
});

test('isRouteAllowed: core routes always, feature routes only when approved, null = all', () => {
  assert.equal(isRouteAllowed('/sessions', []), true);
  assert.equal(isRouteAllowed('/campaigns', []), false);
  assert.equal(isRouteAllowed('/campaigns', ['campaigns']), true);
  assert.equal(isRouteAllowed('/campaign-analytics', ['campaigns']), true);
  assert.equal(isRouteAllowed('/ai-calling', ['campaigns']), false);
  assert.equal(isRouteAllowed('/ai-calling', null), true);
});

test('Meta Ads opens only for the owner, never for a customer or viewer key', () => {
  assert.equal(canOpenPage('/meta-ads', 'admin', null), true);
  assert.equal(canOpenPage('/meta-ads', 'operator', ['socialAutomation']), false);
  assert.equal(canOpenPage('/meta-ads', 'admin', ['socialAutomation']), false);
  assert.equal(canOpenPage('/meta-ads', 'operator', null), false);
  assert.equal(canOpenPage('/meta-ads', 'viewer', null), false);
});

test('Seller Hub opens with either of its two permissions, and neither gives the other', () => {
  for (const [board, papers] of [
    ['sellerHub', 'sellerPapers'],
    ['/seller-hub', '/seller-papers'],
  ]) {
    assert.equal(canOpenPage('/seller-hub', 'operator', [board]), true);
    assert.equal(canOpenPage('/seller-hub', 'operator', [papers]), true);
    assert.equal(canOpenPage('/seller-hub', 'viewer', [papers]), false);
    assert.equal(isRouteAllowed('/seller-papers', [board]), false);
    assert.equal(isRouteAllowed('/seller-hub', [papers]), false);
  }
  assert.equal(canOpenPage('/seller-hub', 'operator', ['campaigns']), false);
});

test('viewers do not get the pages the API refuses them; operators keep them', () => {
  for (const route of [
    '/growth',
    '/library',
    '/social-automation',
    '/google-business',
    '/assignment-rules',
    '/sync',
    '/commerce',
    '/seller-hub',
    '/seller-papers',
  ]) {
    assert.equal(canOpenPage(route, 'viewer', null), false, route);
    assert.equal(canOpenPage(route, 'operator', null), true, route);
    assert.equal(canOpenPage(route, 'admin', null), true, route);
  }
  assert.equal(canOpenPage('/campaigns', 'viewer', null), true);
  assert.equal(canOpenPage('/growth', 'operator', ['growth']), true);
  assert.equal(canOpenPage('/growth', 'operator', ['library']), false);
  assert.equal(canOpenPage('/integrations', 'operator', ['integrations']), true);
  assert.equal(canOpenPage('/sync', 'operator', ['integrations']), true);
  assert.equal(canOpenPage('/commerce', 'operator', ['commerce']), true);
});

test('button rules follow the API guard', () => {
  assert.equal(isOwnerKey('admin', null), true);
  assert.equal(isOwnerKey('admin', ['workflows']), false);
  assert.equal(canManageOwnBusiness('admin', null), true);
  assert.equal(canManageOwnBusiness('operator', ['campaigns']), true);
  assert.equal(canManageOwnBusiness('operator', null), false);
  assert.equal(canManageOwnBusiness('viewer', ['campaigns']), false);
});

test('username lookup: unscoped admin and operator keys only, like its API', () => {
  assert.equal(canOpenPage('/username-lookup', 'admin', null), true);
  assert.equal(canOpenPage('/username-lookup', 'operator', null), true);
  assert.equal(canOpenPage('/username-lookup', 'viewer', null), false);
  assert.equal(canOpenPage('/username-lookup', 'admin', ['socialAutomation']), false);
});
