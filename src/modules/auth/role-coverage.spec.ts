import 'reflect-metadata';
import { OWN_BUSINESS_KEY, REQUIRED_ROLE_KEY } from './decorators/auth.decorators';
import { ApiKeyRole } from './entities/api-key.entity';
import { IntegrationInstanceController } from '../integration/integration-instance.controller';
import { RedriveController } from '../integration/redrive.controller';
import { IntegrationController } from '../integrations/integration.controller';
import { SyncController } from '../integrations/sync.controller';
import { ShopifyController } from '../commerce/shopify.controller';
import { WebhooksListController } from '../webhook/webhooks-list.controller';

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
});
