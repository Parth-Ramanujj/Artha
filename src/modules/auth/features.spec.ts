import * as fs from 'fs';
import * as path from 'path';
import { Controller } from '@nestjs/common';
import {
  CORE_CONTROLLER_PATHS,
  FEATURE_CONTROLLER_PATHS,
  PAGE_KEY_ROUTES,
  PAGE_ROUTES,
  UNRESTRICTED_ONLY_CONTROLLER_PATHS,
  canUseFeature,
  featureOfController,
  isCustomerKey,
  pagesOf,
  pagesReachRoute,
} from './features';

function listControllerFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listControllerFiles(full, out);
    else if (entry.name.endsWith('.controller.ts')) out.push(full);
  }
  return out;
}

describe('feature permissions', () => {
  it('every controller route prefix is in one of the lists (no silent bypass)', () => {
    const classified = new Set<string>([
      ...CORE_CONTROLLER_PATHS,
      ...UNRESTRICTED_ONLY_CONTROLLER_PATHS,
      ...Object.values(FEATURE_CONTROLLER_PATHS).flat(),
    ]);
    const prefixes = listControllerFiles(path.resolve(__dirname, '..')).flatMap(f =>
      [...fs.readFileSync(f, 'utf8').matchAll(/@Controller\(\s*['"]([^'"]*)['"]/g)].map(m => m[1]),
    );
    expect(prefixes.length).toBeGreaterThan(40);
    expect(prefixes.filter(p => !classified.has(p))).toEqual([]);
  });

  it('username lookup is refused to every key limited to features or pages', () => {
    @Controller('username-lookup')
    class UsernameLookupLike {}
    const feature = featureOfController(UsernameLookupLike);

    expect(canUseFeature(null, feature)).toBe(true);
    expect(canUseFeature([], feature)).toBe(false);
    expect(canUseFeature(Object.keys(FEATURE_CONTROLLER_PATHS), feature)).toBe(false);
    expect(pagesReachRoute(Object.keys(PAGE_ROUTES), 'POST', '/api/username-lookup')).toBe(false);
  });

  it('no prefix is listed twice', () => {
    const all = [...CORE_CONTROLLER_PATHS, ...Object.values(FEATURE_CONTROLLER_PATHS).flat()];
    expect(all.length).toBe(new Set(all).size);
  });

  it('resolves a controller class to its feature from its route prefix', () => {
    @Controller('campaigns')
    class CampaignsLike {}
    @Controller('sessions/:sessionId/messages')
    class MessagesLike {}
    @Controller('something-new')
    class Unknown {}

    expect(featureOfController(CampaignsLike)).toBe('campaigns');
    expect(featureOfController(MessagesLike)).toBe('core');
    expect(featureOfController(Unknown)).toBeUndefined();
  });

  it('isCustomerKey: only business keys with an approved-features list get the strict tenant rules', () => {
    expect(isCustomerKey({ businessId: 'b1', allowedFeatures: [] })).toBe(true);
    expect(isCustomerKey({ businessId: 'b1', allowedFeatures: ['campaigns'] })).toBe(true);
    expect(isCustomerKey({ businessId: 'b1', allowedFeatures: null })).toBe(false);
    expect(isCustomerKey({ businessId: null, allowedFeatures: [] })).toBe(false);
  });

  it('every route of a page exists on the server', () => {
    const spec = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../openapi.json'), 'utf8')) as {
      paths: Record<string, Record<string, unknown>>;
    };
    const routes = Object.entries(spec.paths).flatMap(([p, methods]) =>
      Object.keys(methods).map(m => [m.toUpperCase(), p.replace(/\{(\w+)\}/g, ':$1')] as const),
    );
    const missing = Object.entries<readonly string[]>({ ...PAGE_ROUTES, always: PAGE_KEY_ROUTES }).flatMap(
      ([page, entries]) =>
        entries
          .filter(entry => {
            const [only, pattern] = entry.includes(' ') ? entry.split(' ') : [null, entry];
            const root = '/api/' + pattern.replace(/\/\*$/, '');
            return !routes.some(
              ([m, p]) => (!only || m === only) && (p === root || (pattern.endsWith('/*') && p.startsWith(root + '/'))),
            );
          })
          .map(entry => `${page} ${entry}`),
    );
    expect(missing).toEqual([]);
  });

  it('a key limited to pages reaches the routes of those pages only', () => {
    const can = (pages: string[], method: string, route?: string) => pagesReachRoute(pages, method, route);
    expect(can(['/leads'], 'GET', '/api/workflows/leads/list')).toBe(true);
    expect(can(['/leads'], 'GET', '/api/workflows')).toBe(false);
    expect(can(['/leads'], 'GET', '/api/sessions/:sessionId/messages')).toBe(false);
    expect(can(['/leads'], 'GET', '/api/sessions')).toBe(true); // the number picker
    expect(can(['/leads'], 'POST', '/api/sessions')).toBe(false);
    expect(can(['/sessions'], 'POST', '/api/sessions')).toBe(true);
    expect(can(['/sessions'], 'GET', '/api/sessions/:id/chats')).toBe(false);
    expect(can(['/ai-agents'], 'GET', '/api/ai/knowledge')).toBe(false);
    expect(can(['/campaigns'], 'GET', '/api/campaigns-other')).toBe(false);
    // Fails closed: no route, an unknown page, a page name that is a property of every object.
    expect(can(['/leads'], 'GET', undefined)).toBe(false);
    expect(can(['/unknown', 'constructor'], 'GET', '/api/campaigns')).toBe(false);
  });

  it('pagesOf: only a list with pages limits by page', () => {
    expect(pagesOf(null)).toBeNull();
    expect(pagesOf([])).toBeNull();
    expect(pagesOf(['campaigns'])).toBeNull();
    expect(pagesOf(['campaigns', '/leads'])).toEqual(['/leads']);
  });

  it('canUseFeature: null allows all, core always allowed, unknown denied for restricted keys', () => {
    expect(canUseFeature(null, 'campaigns')).toBe(true);
    expect(canUseFeature(null, undefined)).toBe(true);
    expect(canUseFeature([], 'core')).toBe(true);
    expect(canUseFeature(['campaigns'], 'campaigns')).toBe(true);
    expect(canUseFeature(['campaigns'], 'aiCalling')).toBe(false);
    expect(canUseFeature(['campaigns'], undefined)).toBe(false);
  });
});
