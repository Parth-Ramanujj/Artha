import { DataSource } from 'typeorm';
import { ApiKey, ApiKeyRole } from '../../auth/entities/api-key.entity';
import { UserAccount } from '../../auth/entities/user-account.entity';
import { SellerMember } from '../entities/seller-member.entity';
import type { SellerContext } from './seller-area.guard';
import { SellerTeamService } from './seller-team.service';

describe('SellerTeamService (SQLite)', () => {
  let ds: DataSource;
  let service: SellerTeamService;
  let n = 0;
  const logInfo = jest.fn();

  const login = async (name: string, over: Partial<UserAccount> = {}) =>
    (
      await ds.getRepository(UserAccount).insert({
        loginId: `login${n++}`,
        name,
        passwordHash: 'scrypt$hash',
        businessId: 'biz-a',
        allowedFeatures: ['sellerHub'],
        ...over,
      })
    ).identifiers[0].id as string;
  const key = async (name: string, over: Partial<ApiKey> = {}) =>
    (
      await ds.getRepository(ApiKey).insert({
        name,
        keyHash: `hash${n++}`,
        keyPrefix: 'owa_k1_abcde',
        businessId: 'biz-a',
        allowedFeatures: null,
        ...over,
      })
    ).identifiers[0].id as string;
  const me = (memberId: string, businessId = 'biz-a'): SellerContext => ({
    businessId,
    memberId,
    role: 'owner',
    name: '',
    isSuperAdmin: false,
  });
  const roles = async () =>
    Object.fromEntries((await service.list(me(''))).map(m => [m.name, m.role])) as Record<string, string>;

  beforeEach(async () => {
    logInfo.mockReset();
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ApiKey, SellerMember, UserAccount],
      synchronize: true,
    }).initialize();
    service = new SellerTeamService(
      ds.getRepository(SellerMember),
      ds.getRepository(UserAccount),
      ds.getRepository(ApiKey),
      { logInfo } as never,
    );
  });
  afterEach(() => ds.destroy());

  it('lists the logins and keys of the business without any secret, and not the keys a login makes for itself', async () => {
    const asha = await login('Asha');
    await key('Login: login0', { accountId: asha });
    await key('Packing PC');
    await login('Other', { businessId: 'biz-b' });
    await key('Other key', { businessId: 'biz-b' });
    const team = await service.list(me(asha));
    expect(team).toMatchObject([
      { id: asha, kind: 'login', name: 'Asha', role: 'owner', canOpen: true, isMe: true },
      { kind: 'key', name: 'Packing PC', role: 'owner', canOpen: true, isMe: false },
    ]);
    expect(JSON.stringify(team)).not.toMatch(/hash|owa_k1|login0/);
  });

  it('changes a role, writes it in the log, and answers 404 for a member of another business', async () => {
    const [asha, ravi] = [await login('Asha'), await login('Ravi')];
    const other = await login('Other', { businessId: 'biz-b' });
    expect(await service.setRole(me(asha), ravi, 'warehouse')).toMatchObject({ id: ravi, role: 'warehouse' });
    await service.setRole(me(asha), ravi, 'accountant');
    expect(await roles()).toEqual({ Asha: 'owner', Ravi: 'accountant' });
    expect(await ds.getRepository(SellerMember).count()).toBe(1);
    expect(logInfo.mock.calls[1]).toMatchObject([
      'seller_data_changed',
      {
        businessId: 'biz-a',
        metadata: { record: 'role', id: ravi, before: { role: 'warehouse' }, after: { role: 'accountant' } },
      },
    ]);
    await expect(service.setRole(me(asha), other, 'warehouse')).rejects.toThrow('Team member not found');
    expect(await ds.getRepository(SellerMember).countBy({ memberId: other })).toBe(0);
  });

  it('keeps at least one owner', async () => {
    const [asha, ravi] = [await login('Asha'), await login('Ravi')];
    await service.setRole(me(asha), ravi, 'manager');
    await expect(service.setRole(me(asha), asha, 'manager')).rejects.toThrow('Keep at least one owner');
    await service.setRole(me(asha), ravi, 'owner');
    await service.setRole(me(asha), asha, 'manager');
    expect(await roles()).toEqual({ Asha: 'manager', Ravi: 'owner' });
  });

  it('does not count an owner who cannot open the Seller Hub', async () => {
    const asha = await login('Asha');
    await login('Left', { isActive: false });
    await login('Only reads', { role: ApiKeyRole.VIEWER });
    await key('Expired', { expiresAt: new Date(Date.now() - 1000) });
    await key('WhatsApp only', { allowedFeatures: ['campaigns'] });
    await key('One number', { allowedSessions: ['s1'] });
    await key('One page', { allowedFeatures: ['/chats'] });
    expect((await service.list(me(asha))).filter(m => m.canOpen).map(m => m.name)).toEqual(['Asha']);
    await expect(service.setRole(me(asha), asha, 'manager')).rejects.toThrow('Keep at least one owner');
    await key('Seller Hub page', { allowedFeatures: ['/seller-hub'] });
    expect((await service.setRole(me(asha), asha, 'manager')).role).toBe('manager');
  });

  it('keeps an owner when two demote each other at the same moment', async () => {
    const [asha, ravi] = [await login('Asha'), await login('Ravi')];
    const both = await Promise.allSettled([
      service.setRole(me(asha), ravi, 'manager'),
      service.setRole(me(ravi), asha, 'manager'),
    ]);
    expect(both.map(r => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(await roles()).toEqual({ Asha: 'owner', Ravi: 'manager' });
  });

  it('lets the super admin change the only member of the Default business: the super admin stays an owner', async () => {
    const only = await key('Only key');
    const admin = { ...me('root'), isSuperAdmin: true };
    expect((await service.setRole(admin, only, 'warehouse')).role).toBe('warehouse');
  });
});
