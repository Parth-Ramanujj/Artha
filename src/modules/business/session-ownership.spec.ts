import { ForbiddenException } from '@nestjs/common';
import { BusinessService } from './business.service';

const sessions: Record<string, string | null> = { a1: 'bizA', a2: 'bizA', b1: 'bizB', shared: null };

function setup() {
  return new BusinessService(
    { findOne: () => Promise.resolve({ id: 'def', slug: 'default' }) } as never,
    {} as never,
    {} as never,
    {
      findOne: ({ where }: { where: { id: string } }) =>
        Promise.resolve(where.id in sessions ? { id: where.id, businessId: sessions[where.id] } : null),
    } as never,
  );
}

describe('session ownership', () => {
  const keyA = { businessId: 'bizA', allowedSessions: null };

  it("lets a customer key use its own number and refuses another customer's", async () => {
    const svc = setup();
    await expect(svc.assertSessionUsable(keyA, 'a1')).resolves.toBeUndefined();
    for (const id of ['b1', 'shared', 'missing']) {
      await expect(svc.assertSessionUsable(keyA, id)).rejects.toThrow(ForbiddenException);
    }
  });

  it('honours a key limited to some numbers', async () => {
    const svc = setup();
    await expect(svc.assertSessionUsable({ ...keyA, allowedSessions: ['a1'] }, 'a2')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('leaves the super admin free to use any number, as on the normal send routes', async () => {
    await expect(
      setup().assertSessionUsable({ businessId: null, allowedSessions: null }, 'b1'),
    ).resolves.toBeUndefined();
  });

  it('checks saved jobs by business; the default business is the super admin', async () => {
    const svc = setup();
    expect(await svc.mayUseSession('bizA', 'a1')).toBe(true);
    expect(await svc.mayUseSession('bizA', 'b1')).toBe(false);
    expect(await svc.mayUseSession('def', 'b1')).toBe(true);
  });
});
