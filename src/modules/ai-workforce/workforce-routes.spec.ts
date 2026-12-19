import { randomUUID } from 'crypto';
import { ForbiddenException, INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { applyGlobalValidation } from '../../config/app-validation';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { ApiKeyGuard } from '../auth/guards/api-key.guard';
import { BusinessScopeGuard } from '../auth/guards/business-scope.guard';
import { Business } from '../business/entities/business.entity';
import { Session } from '../session/entities/session.entity';
import { AiWorkforceController } from './ai-workforce.controller';
import { AiWorkforceService } from './ai-workforce.service';
import { PartnerController } from './partner.controller';
import { WorkforceInsightsService } from './workforce-insights.service';
import { WorkforcePipelineService } from './workforce-pipeline.service';

/** Every route of a controller, read from its decorators, so a new route is checked without adding it here. */
function routesOf(controller: { prototype: object }) {
  const proto = controller.prototype as Record<string, object>;
  const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
  return Object.getOwnPropertyNames(proto).flatMap(name => {
    const path = Reflect.getMetadata(PATH_METADATA, proto[name]) as string | undefined;
    const verb = Reflect.getMetadata(METHOD_METADATA, proto[name]) as RequestMethod | undefined;
    if (path === undefined || verb === undefined) return []; // the constructor has the controller's own path
    return [
      {
        method: RequestMethod[verb].toLowerCase() as 'get',
        path: `/api/${base}/${path.replace(/:\w+/g, randomUUID())}`,
      },
    ];
  });
}

describe('AI workforce routes', () => {
  let app: INestApplication;
  let active = true;
  const called: string[] = [];
  /** A service whose every method only notes that the request reached it. */
  const reached = (over: object = {}) =>
    new Proxy(over as Record<string, unknown>, {
      get: (own, name) =>
        // Nest looks for lifecycle hooks and awaits providers; those are no service methods.
        typeof name !== 'string' || name === 'then' || name.startsWith('on') || name.endsWith('Shutdown')
          ? undefined
          : (own[name] ?? (() => (called.push(name), Promise.resolve({})))),
    });

  const operator = { role: ApiKeyRole.OPERATOR, businessId: 'b', allowedFeatures: [] };
  const keys: Record<string, object> = {
    owner: { role: ApiKeyRole.ADMIN, businessId: null },
    'admin for one number': { role: ApiKeyRole.ADMIN, businessId: null, allowedSessions: ['s'] },
    partner: operator,
    agent: { ...operator, allowedFeatures: ['salesAgent', 'campaigns', 'followup'] },
    business: { ...operator, allowedFeatures: null },
    'business admin': { ...operator, role: ApiKeyRole.ADMIN },
  };
  const statusOf = async (key: string | null, { method, path }: ReturnType<typeof routesOf>[number]) => {
    const req = request(app.getHttpServer() as Parameters<typeof request>[0])[method](path);
    if (key) void req.set('X-API-Key', key);
    return (await req.send(method === 'get' ? undefined : {})).status;
  };

  beforeAll(async () => {
    const partnerForKey = (key?: ApiKey) =>
      key?.id === 'partner'
        ? Promise.resolve({ id: 'p', businessId: 'b' })
        : Promise.reject(new ForbiddenException('This API key is not a partner key'));
    const moduleRef = await Test.createTestingModule({
      controllers: [AiWorkforceController, PartnerController],
      providers: [
        { provide: APP_GUARD, useClass: ApiKeyGuard },
        { provide: APP_GUARD, useClass: BusinessScopeGuard },
        { provide: AiWorkforceService, useValue: reached({ partnerForKey }) },
        { provide: WorkforceInsightsService, useValue: reached() },
        { provide: WorkforcePipelineService, useValue: reached() },
        {
          provide: AuthService,
          // The real one, but with these keys instead of stored ones.
          useValue: Object.assign(Object.create(AuthService.prototype) as AuthService, {
            onModuleInit: () => undefined,
            onModuleDestroy: () => undefined,
            sessionRepository: { find: () => Promise.resolve([]) },
            validateApiKey: (name: string) => Promise.resolve({ id: name, name, ...keys[name] }),
          }),
        },
        { provide: AuditService, useValue: { logWarn: () => Promise.resolve(null) } },
        { provide: ConfigService, useValue: { get: (_: string, fallback?: unknown) => fallback } },
        { provide: getRepositoryToken(Session, 'data'), useValue: { findOne: () => Promise.resolve(null) } },
        {
          provide: getRepositoryToken(Business, 'data'),
          useValue: { findOne: () => Promise.resolve({ id: 'b', isActive: active }) },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    applyGlobalValidation(app);
    await app.init();
  });
  afterAll(() => app.close());
  beforeEach(() => {
    active = true;
    called.length = 0;
  });

  it('only the price list is public', async () => {
    const open: string[] = [];
    for (const route of [...routesOf(AiWorkforceController), ...routesOf(PartnerController)]) {
      if ((await statusOf(null, route)) !== 401) open.push(`${route.method} ${route.path}`);
    }
    expect(open).toEqual(['get /api/ai-workforce/public/catalog']);
  });

  it('the owner reaches every admin route, and no other key reaches one', async () => {
    const routes = routesOf(AiWorkforceController).filter(r => !r.path.includes('/public/'));
    expect(routes.length).toBeGreaterThan(15);
    for (const route of routes) {
      expect([401, 403, 404]).not.toContain(await statusOf('owner', route));
      called.length = 0;
      for (const key of Object.keys(keys).filter(k => k !== 'owner')) {
        expect([key, route, await statusOf(key, route)]).toEqual([key, route, 403]);
      }
      expect(called).toEqual([]);
    }
  });

  it('a partner route works only for a partner key of an active business', async () => {
    const routes = routesOf(PartnerController);
    expect(routes.length).toBeGreaterThan(20);
    for (const route of routes) {
      active = true;
      expect([401, 403, 404]).not.toContain(await statusOf('partner', route));
      called.length = 0;
      for (const key of ['agent', 'business']) {
        // 400 = the empty body was refused before the key was looked at; nothing ran either way.
        expect([400, 403]).toContain(await statusOf(key, route));
      }
      active = false; // deactivated or deleted
      expect([route, await statusOf('partner', route)]).toEqual([route, 403]);
      expect(called).toEqual([]);
    }
  });
});
