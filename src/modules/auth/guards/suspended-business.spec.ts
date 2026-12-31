import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BusinessScopeGuard } from './business-scope.guard';

// SEC-04: a suspended business's keys still created numbers, added webhooks and sent messages,
// because each controller had to ask for the check itself. Owner decision 2026-12-21: read and pay only.
describe('BusinessScopeGuard and a suspended business', () => {
  const guard = (isActive: boolean) =>
    new BusinessScopeGuard(new Reflector(), {
      findOne: () => Promise.resolve({ id: 'b1', isActive }),
    } as never);
  const ctx = (method: string, url: string, apiKey: object) =>
    ({
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => ({ method, originalUrl: url, apiKey }) }),
    }) as unknown as ExecutionContext;
  const customer = { businessId: 'b1', role: 'operator' };

  it('refuses every change from a suspended business', async () => {
    for (const [m, u] of [
      ['POST', '/api/sessions'],
      ['POST', '/api/webhooks'],
      ['POST', '/api/sessions/s1/messages/send-text'],
      ['DELETE', '/api/templates/t1'],
    ]) {
      await expect(guard(false).canActivate(ctx(m, u, customer))).rejects.toThrow(ForbiddenException);
    }
  });

  it('still lets it read and pay', async () => {
    await expect(guard(false).canActivate(ctx('GET', '/api/sessions', customer))).resolves.toBe(true);
    await expect(guard(false).canActivate(ctx('POST', '/api/wallet/recharge/order?x=1', customer))).resolves.toBe(true);
    await expect(guard(false).canActivate(ctx('POST', '/api/wallet/recharge/verify', customer))).resolves.toBe(true);
  });

  it('leaves an active business and the owner key alone', async () => {
    await expect(guard(true).canActivate(ctx('POST', '/api/sessions', customer))).resolves.toBe(true);
    await expect(guard(false).canActivate(ctx('POST', '/api/sessions', { role: 'admin' }))).resolves.toBe(true);
  });
});
