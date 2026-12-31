import { REQUIRED_ROLE_KEY } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { CannedResponseController } from './canned-response.controller';

describe('CannedResponseController', () => {
  // Business keys never reach admin routes, so an admin-only delete locks tenants out of their own replies.
  it('lets an operator delete, like create and update', () => {
    const roleOf = (method: 'create' | 'update' | 'remove') =>
      Reflect.getMetadata(
        REQUIRED_ROLE_KEY,
        Object.getOwnPropertyDescriptor(CannedResponseController.prototype, method)!.value as object,
      ) as ApiKeyRole;
    expect([roleOf('create'), roleOf('update'), roleOf('remove')]).toEqual([
      ApiKeyRole.OPERATOR,
      ApiKeyRole.OPERATOR,
      ApiKeyRole.OPERATOR,
    ]);
  });
});
