import { ForbiddenException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import type { ApiKey } from '../../auth/entities/api-key.entity';
import type { BusinessService } from '../../business/business.service';
import { SellerMember } from '../entities/seller-member.entity';
import { SellerAreaGuard, SellerRoute, type SellerContext } from './seller-area.guard';
import { SELLER_AREAS, type SellerArea, type SellerRole } from './seller-roles';

/** Straight from the reference: who may open what. */
const MATRIX: Record<SellerArea, SellerRole[]> = {
  overview: ['owner', 'manager', 'catalog', 'warehouse', 'accountant'],
  catalog: ['owner', 'manager', 'catalog'],
  listings: ['owner', 'manager', 'catalog'],
  stock: ['owner', 'manager', 'catalog', 'warehouse'],
  pricing: ['owner', 'manager', 'accountant'],
  orders: ['owner', 'manager', 'warehouse', 'accountant'],
  payments: ['owner', 'manager', 'accountant'],
  connections: ['owner', 'manager'],
  onboarding: ['owner', 'manager', 'accountant'],
  papers: ['owner', 'manager', 'accountant'],
  team: ['owner'],
};

describe('SellerAreaGuard', () => {
  let ds: DataSource;
  let guard: SellerAreaGuard;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerMember],
      synchronize: true,
    }).initialize();
    guard = new SellerAreaGuard(new Reflector(), ds.getRepository(SellerMember), {
      getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default' }),
    } as unknown as BusinessService);
  });
  afterEach(() => ds.destroy());

  /** What the guard hands to the route, or 'refused'. */
  const call = async (area: SellerArea | null, key: Partial<ApiKey> | null) => {
    const request: { apiKey?: Partial<ApiKey> | null; seller?: SellerContext } = { apiKey: key };
    const handler = () => undefined;
    if (area) SellerRoute(area)(handler, 'x', { value: handler });
    const context = {
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return guard.canActivate(context).then(
      () => request.seller!,
      (err: unknown) => {
        expect(err).toBeInstanceOf(ForbiddenException);
        return 'refused' as const;
      },
    );
  };

  it('opens exactly the areas of each role', async () => {
    const roles = MATRIX.overview;
    for (const role of roles)
      await ds.getRepository(SellerMember).insert({ businessId: 'biz-a', memberId: `acc-${role}`, role });
    for (const area of SELLER_AREAS) {
      const open: SellerRole[] = [];
      for (const role of roles) {
        const got = await call(area, { id: 'login', accountId: `acc-${role}`, businessId: 'biz-a', name: 'Asha' });
        if (got !== 'refused') open.push(got.role);
      }
      expect([area, open]).toEqual([area, MATRIX[area]]);
    }
  });

  it('treats a key without a role as the owner, and a role counts in its own business only', async () => {
    await ds.getRepository(SellerMember).insert({ businessId: 'biz-a', memberId: 'key-1', role: 'warehouse' });
    expect(await call('pricing', { id: 'key-1', businessId: 'biz-a', name: 'Packing' })).toBe('refused');
    expect(await call('pricing', { id: 'key-1', businessId: 'biz-b', name: 'Packing' })).toEqual({
      businessId: 'biz-b',
      role: 'owner',
      memberId: 'key-1',
      name: 'Packing',
      isSuperAdmin: false,
    });
  });

  it('gives the super admin the Default business, and refuses a route without an area and a call without a key', async () => {
    const admin = { id: 'root', businessId: null, role: 'admin', name: 'Root' } as Partial<ApiKey>;
    expect(await call('team', admin)).toMatchObject({ businessId: 'default', isSuperAdmin: true, role: 'owner' });
    expect(await call(null, admin)).toBe('refused');
    expect(await call('overview', null)).toBe('refused');
  });
});
