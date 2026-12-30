import 'reflect-metadata';
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA } from '@nestjs/common/constants';
import { OWN_BUSINESS_KEY, REQUIRED_ROLE_KEY } from './decorators/auth.decorators';
import { ApiKeyRole } from './entities/api-key.entity';
import { IntegrationInstanceController } from '../integration/integration-instance.controller';
import { RedriveController } from '../integration/redrive.controller';
import { IntegrationController } from '../integrations/integration.controller';
import { SyncController } from '../integrations/sync.controller';
import { ShopifyController } from '../commerce/shopify.controller';
import { WebhooksListController } from '../webhook/webhooks-list.controller';
import { AssignmentRuleController } from '../conversation/assignment-rule.controller';
import { FollowupController } from '../conversation/followup.controller';
import { NotificationController } from '../conversation/notification.controller';
import { MessageStudioController } from '../message-studio/message-studio.controller';
import { SellerHubModule } from '../seller-hub/seller-hub.module';
import { SELLER_AREA_KEY, SellerAreaGuard } from '../seller-hub/team/seller-area.guard';
import { SELLER_AREAS, type SellerArea } from '../seller-hub/team/seller-roles';

// The dashboard's client-side role (seeded from localStorage) is cosmetic UX only — the ACTUAL
// authorization boundary is the backend @RequireRole guard. These assertions lock that the sensitive
// ADMIN-only integration provisioning / redrive surfaces are role-gated server-side at the class level,
// so a tampered client role can never reach them regardless of what the browser claims.
describe('admin controller role coverage (server-side authorization is the real gate)', () => {
  it.each([
    ['IntegrationInstanceController', IntegrationInstanceController],
    ['RedriveController', RedriveController],
  ])('%s requires the ADMIN role at the class level', (_name, controller) => {
    expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, controller)).toBe(ApiKeyRole.ADMIN);
  });

  it('SyncController requires OPERATOR on reads/exports and @OwnBusinessAdmin on writes', () => {
    const proto = SyncController.prototype as unknown as Record<string, object>;
    for (const method of ['findAll', 'findOne', 'export', 'trigger']) {
      expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, proto[method])).toBe(ApiKeyRole.OPERATOR);
    }
    for (const method of ['create', 'update', 'remove']) {
      expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, proto[method])).toBe(ApiKeyRole.ADMIN);
      expect(Reflect.getMetadata(OWN_BUSINESS_KEY, proto[method])).toBe(true);
    }
  });

  it('IntegrationController and ShopifyController mark customer-writable admin routes @OwnBusinessAdmin', () => {
    const intProto = IntegrationController.prototype as unknown as Record<string, object>;
    for (const method of ['create', 'update', 'test', 'testEmail', 'connect', 'disconnect', 'remove']) {
      expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, intProto[method])).toBe(ApiKeyRole.ADMIN);
      expect(Reflect.getMetadata(OWN_BUSINESS_KEY, intProto[method])).toBe(true);
    }
    const shopProto = ShopifyController.prototype as unknown as Record<string, object>;
    for (const method of ['connect', 'disconnect', 'sync', 'recovery', 'test']) {
      expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, shopProto[method])).toBe(ApiKeyRole.ADMIN);
      expect(Reflect.getMetadata(OWN_BUSINESS_KEY, shopProto[method])).toBe(true);
    }
  });

  it('WebhooksListController exposes list and deliveryFailures to OPERATOR keys (FUNC-10)', () => {
    const proto = WebhooksListController.prototype as unknown as Record<string, object>;
    expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, proto['findAll'])).toBe(ApiKeyRole.OPERATOR);
    expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, proto['deliveryFailures'])).toBe(ApiKeyRole.OPERATOR);
  });

  it('Seller Hub: every route has a team area and a role, and only the super admin changes the marketplace list', () => {
    // The marketplaces fetch photos and the timer calls in without a key; each route there checks a secret of its own.
    const open = ['SellerMediaController', 'SellerCallbackController'];
    const all = Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, SellerHubModule) as (new () => object)[];
    const controllers = all.filter(c => !open.includes(c.name));
    expect(all.length - controllers.length).toBe(open.length);
    for (const controller of controllers) {
      expect([controller.name, Reflect.getMetadata(GUARDS_METADATA, controller)]).toEqual([
        controller.name,
        expect.arrayContaining([SellerAreaGuard]),
      ]);
      expect(Reflect.getMetadata(OWN_BUSINESS_KEY, controller)).toBeUndefined();
      const proto = controller.prototype as unknown as Record<string, object>;
      const routes = Object.getOwnPropertyNames(proto).filter(m => Reflect.hasMetadata(METHOD_METADATA, proto[m]));
      expect(routes.length).toBeGreaterThan(0);
      for (const route of routes) {
        const area = Reflect.getMetadata(SELLER_AREA_KEY, proto[route]) as SellerArea;
        expect([controller.name, route, SELLER_AREAS.includes(area)]).toEqual([controller.name, route, true]);
        const role = /^(create|update)Platform$/.test(route) ? ApiKeyRole.ADMIN : ApiKeyRole.OPERATOR;
        expect([route, Reflect.getMetadata(REQUIRED_ROLE_KEY, proto[route])]).toEqual([route, role]);
        expect(Reflect.getMetadata(OWN_BUSINESS_KEY, proto[route])).toBeUndefined();
      }
    }
  });

  // Meta Ads and A/B test delete stay super-admin only (marketing FUNC-10). A customer's own admin key manages these for its own business; each handler scopes by the key's business (FUNC-02).
  it.each([
    ['AssignmentRuleController', AssignmentRuleController, ['create', 'update', 'remove']],
    ['FollowupController', FollowupController, ['removeRule']],
    ['NotificationController', NotificationController, ['deleteAll']],
    ['MessageStudioController', MessageStudioController, ['updateSettings']],
  ] as const)('%s lets a customer admin key run its own-business admin routes', (_name, controller, methods) => {
    const proto = controller.prototype as unknown as Record<string, object>;
    for (const method of methods) {
      expect(Reflect.getMetadata(REQUIRED_ROLE_KEY, proto[method])).toBe(ApiKeyRole.ADMIN);
      expect(Reflect.getMetadata(OWN_BUSINESS_KEY, proto[method])).toBe(true);
    }
  });
});
