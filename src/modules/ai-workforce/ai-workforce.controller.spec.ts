import { randomUUID } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AddWallet1789000000000 } from '../../database/migrations/1789000000000-AddWallet';
import { AddShopifyCommerce1790000000000 } from '../../database/migrations/1790000000000-AddShopifyCommerce';
import { AddAiWorkforceSettings1790600000000 } from '../../database/migrations/1790600000000-AddAiWorkforceSettings';
import { AddWorkforcePartners1790700000000 } from '../../database/migrations/1790700000000-AddWorkforcePartners';
import { AddWorkforceHireTracking1790800000000 } from '../../database/migrations/1790800000000-AddWorkforceHireTracking';
import { AddWorkforceAdminLimits1791000000000 } from '../../database/migrations/1791000000000-AddWorkforceAdminLimits';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { WalletSettings } from '../wallet/entities/wallet-settings.entity';
import { WalletService } from '../wallet/wallet.service';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforcePartner } from './entities/workforce-partner.entity';
import { WorkforceCustomer } from './entities/workforce-customer.entity';
import { WorkforceHire } from './entities/workforce-hire.entity';
import { AiWorkforceService } from './ai-workforce.service';
import {
  CreateCustomerDto,
  CreatePartnerDto,
  PartnerRenewDto,
  RenewDto,
  WorkforceCatalogDto,
} from './ai-workforce.dto';
import { PartnerController } from './partner.controller';
import { BusinessScopeGuard } from '../auth/guards/business-scope.guard';
import { DEFAULT_CATALOG, findAgent, periodPrice, wholesaleMonthly } from './workforce-catalog';

const errorsOf = async (cls: new () => object, body: unknown) =>
  (await validate(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true })).length;

describe('AI Workforce DTOs', () => {
  const valid = {
    setupFee: 1999,
    agents: [{ id: 'sales', monthlyPrice: 2999, includes: 'Up to 1,000 leads' }],
    plans: [{ label: 'Monthly', days: 30, discountPct: 0 }],
  };

  it('accepts a valid price list', async () => {
    expect(await errorsOf(WorkforceCatalogDto, valid)).toBe(0);
  });

  it.each([
    ['negative price', { ...valid, agents: [{ id: 'sales', monthlyPrice: -1 }] }],
    ['zero-day plan', { ...valid, plans: [{ label: 'X', days: 0, discountPct: 0 }] }],
    ['discount over 90%', { ...valid, plans: [{ label: 'X', days: 30, discountPct: 95 }] }],
    ['no plans', { ...valid, plans: [] }],
    ['bad agent id', { ...valid, agents: [{ id: '<script>', monthlyPrice: 1 }] }],
    ['cost field smuggled in', { ...valid, agents: [{ id: 'sales', monthlyPrice: 1, estMonthlyCost: 5 }] }],
  ])('rejects a price list with %s', async (_name, body) => {
    expect(await errorsOf(WorkforceCatalogDto, body)).toBeGreaterThan(0);
  });

  it('a name of spaces is no name', async () => {
    expect(await errorsOf(CreateCustomerDto, { name: '   ' })).toBeGreaterThan(0);
    expect(await errorsOf(CreatePartnerDto, { name: '   ' })).toBeGreaterThan(0);
    expect(plainToInstance(CreateCustomerDto, { name: ' Shop ' }).name).toBe('Shop');
  });

  it('needs a name to create a partner', async () => {
    expect(await errorsOf(CreatePartnerDto, {})).toBeGreaterThan(0);
    expect(await errorsOf(CreatePartnerDto, { name: 'Shah Digital' })).toBe(0);
  });
});

describe('AiWorkforceService (partners)', () => {
  let ds: DataSource;
  let service: AiWorkforceService;
  let wallet: WalletService;
  const keys = new Map<
    string,
    { expiresAt?: string; revoked?: boolean; businessId?: string; allowedFeatures?: string[] | null }
  >();
  const auth = {
    findAll: jest.fn(() =>
      Promise.resolve([...keys].map(([id, k]) => ({ id, businessId: k.businessId, isActive: !k.revoked }))),
    ),
    createApiKey: jest.fn((dto: { expiresAt?: string; businessId?: string; allowedFeatures?: string[] }) => {
      const id = randomUUID();
      keys.set(id, { expiresAt: dto.expiresAt, businessId: dto.businessId, allowedFeatures: dto.allowedFeatures });
      return Promise.resolve({ apiKey: { id, keyPrefix: 'owa_test', ...dto }, rawKey: `raw-${id}` });
    }),
    findOne: jest.fn((id: string) => {
      const key = keys.get(id);
      return key
        ? Promise.resolve({ id, isActive: !key.revoked, allowedFeatures: key.allowedFeatures })
        : Promise.reject(new NotFoundException(`API key with id '${id}' not found`));
    }),
    delete: jest.fn((id: string) => Promise.resolve(void keys.delete(id))),
    update: jest.fn((id: string, dto: { expiresAt?: string; allowedFeatures?: string[] | null }) =>
      // The real one refuses a date that has passed.
      dto.expiresAt && new Date(dto.expiresAt) <= new Date()
        ? Promise.reject(new BadRequestException('expiresAt must be in the future'))
        : Promise.resolve(void Object.assign(keys.get(id)!, dto)),
    ),
    restoreExpiry: jest.fn((id: string, expiresAt: Date) =>
      Promise.resolve(void Object.assign(keys.get(id)!, { expiresAt: expiresAt.toISOString() })),
    ),
    revoke: jest.fn(async (id: string) => {
      await auth.findOne(id);
      Object.assign(keys.get(id)!, { revoked: true });
    }),
    reissueSecret: jest.fn((id: string) =>
      Promise.resolve({ apiKey: { id, keyPrefix: 'owa_new' }, rawKey: `new-${id}` }),
    ),
  };
  const businesses = {
    create: jest.fn(({ name }: { name: string }) => Promise.resolve({ id: randomUUID(), name })),
    remove: jest.fn(),
    findOne: jest.fn((id: string) => Promise.resolve({ id, name: 'Direct customer' })),
    findAll: jest.fn(() => Promise.resolve([])),
    findByIds: jest.fn((ids: string[]) => Promise.resolve(ids.map(id => ({ id, name: 'Direct customer' })))),
  };
  const audit = { logInfo: jest.fn(() => Promise.resolve(null)) };

  beforeEach(async () => {
    keys.clear();
    jest.clearAllMocks();
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [
        Wallet,
        WalletTransaction,
        WalletSettings,
        AiWorkforceSetting,
        WorkforcePartner,
        WorkforceCustomer,
        WorkforceHire,
      ],
    });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddWallet1789000000000().up(qr);
    await new AddShopifyCommerce1790000000000().up(qr);
    await new AddAiWorkforceSettings1790600000000().up(qr);
    await new AddWorkforcePartners1790700000000().up(qr);
    await new AddWorkforceHireTracking1790800000000().up(qr);
    await new AddWorkforceAdminLimits1791000000000().up(qr);
    await qr.release();
    wallet = new WalletService(
      ds.getRepository(Wallet),
      ds.getRepository(WalletTransaction),
      ds.getRepository(WalletSettings),
      {} as never,
      { findOne: jest.fn().mockResolvedValue({ id: 'x' }) } as never,
      { insert: jest.fn() } as never,
      ds,
    );
    service = new AiWorkforceService(
      ds.getRepository(AiWorkforceSetting),
      ds.getRepository(WorkforcePartner),
      ds.getRepository(WorkforceCustomer),
      ds.getRepository(WorkforceHire),
      auth as never,
      wallet,
      businesses as never,
      audit as never,
    );
  });
  afterEach(() => ds.destroy());

  const balanceOf = async (p: WorkforcePartner) => (await wallet.getWallet(p.businessId)).balancePaise / 100;
  const newPartner = async (extra: Partial<WorkforcePartner> = {}) => {
    const { partner, apiKey } = await service.createPartner({ name: `P ${randomUUID().slice(0, 4)}`, maxCustomers: 2 });
    expect(apiKey.key).toMatch(/^raw-/);
    return service.updatePartner(partner.id, extra);
  };

  it('charges the wholesale price, issues an expiring agent key and refuses what the wallet cannot cover', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 5000, 'Partner paid by UPI');
    const customer = await service.createCustomer(partner, { name: 'Shree Ganesh Traders', externalId: 'c-1' });

    const expected = periodPrice(wholesaleMonthly(DEFAULT_CATALOG, 'sales', partner), 30, DEFAULT_CATALOG.plans);
    expect(expected).toBe(1800); // 2999 retail at the default 40% partner discount
    const { hire, apiKey } = await service.hire(
      { customerBusinessId: customer.businessId, agentId: 'sales', days: 30 },
      partner,
    );
    expect(apiKey).toMatch(/^raw-/);
    expect(hire).toMatchObject({ status: 'active', wholesaleCharged: 1800, customerName: 'Shree Ganesh Traders' });
    expect(auth.createApiKey).toHaveBeenLastCalledWith(
      expect.objectContaining({
        businessId: customer.businessId,
        allowedFeatures: ['salesAgent', 'campaigns', 'followup'],
      }),
    );
    expect(await balanceOf(partner)).toBe(3200);

    // Vani costs 3000 a month at wholesale: more than the 3200 left for 60 days.
    await expect(
      service.hire({ customerBusinessId: customer.businessId, agentId: 'calling', days: 60 }, partner),
    ).rejects.toThrow('Not enough wallet balance');
    expect(await balanceOf(partner)).toBe(3200);
    expect(keys.size).toBe(2); // partner key + the first hire: the refused hire's key was removed again
    expect(await ds.getRepository(WorkforceHire).count({ where: { partnerId: partner.id } })).toBe(1);
  });

  it('charges a double renewal of an expired hire only once', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 10000, 'Top up');
    const customer = await service.createCustomer(partner, { name: 'Cafe' });
    const { hire } = await service.hire(
      { customerBusinessId: customer.businessId, agentId: 'sales', days: 30 },
      partner,
    );
    const repo = ds.getRepository(WorkforceHire);
    await repo.update(hire.id, { endsAt: new Date(Date.now() - 86_400_000) });
    const stale = await repo.findOneByOrFail({ id: hire.id });
    // Both calls read the hire before either saves, as two racing requests would.
    jest.spyOn(repo, 'findOne').mockImplementation(() => Promise.resolve(repo.create({ ...stale })));

    await service.renew(hire.id, partner);
    await expect(service.renew(hire.id, partner)).rejects.toThrow();
    expect(await balanceOf(partner)).toBe(10000 - 1800 * 2);
  });

  it('a hire that ran out keeps its old end date when the wallet cannot pay for its renewal', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 1800, 'Top up');
    const customer = await service.createCustomer(partner, { name: 'Cafe' });
    const { hire } = await service.hire(
      { customerBusinessId: customer.businessId, agentId: 'sales', days: 30 },
      partner,
    );
    const endsAt = new Date(Date.now() - 86_400_000);
    await ds.getRepository(WorkforceHire).update(hire.id, { endsAt });
    keys.get(hire.id)!.expiresAt = endsAt.toISOString();

    await expect(service.renew(hire.id, partner, 3650)).rejects.toThrow('Not enough wallet balance');
    expect(keys.get(hire.id)?.expiresAt).toBe(endsAt.toISOString());
    expect((await ds.getRepository(WorkforceHire).findOneByOrFail({ id: hire.id })).endsAt).toEqual(endsAt);
    expect(await balanceOf(partner)).toBe(0);
  });

  it.each([
    ['revoked', (id: string) => auth.revoke(id)],
    ['deleted', (id: string) => auth.delete(id)],
  ])('does not charge to renew a hire whose key was %s; stop and hire again works', async (_name, breakKey) => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 10000, 'Top up');
    const customer = await service.createCustomer(partner, { name: 'Cafe' });
    const input = { customerBusinessId: customer.businessId, agentId: 'sales', days: 30 };
    const { hire } = await service.hire(input, partner);
    await breakKey(hire.id);

    await expect(service.renew(hire.id, partner)).rejects.toThrow('Stop this hire and hire the agent again');
    expect(await balanceOf(partner)).toBe(10000 - 1800);
    expect((await ds.getRepository(WorkforceHire).findOneByOrFail({ id: hire.id })).endsAt).toEqual(hire.endsAt);

    await service.stop(hire.id, partner);
    await expect(service.hire(input, partner)).resolves.toMatchObject({ hire: { status: 'active' } });
  });

  describe('when the database fails half-way', () => {
    const input = { agentId: 'sales', days: 30 };
    // Not toThrow: with several suites in one process, the driver's error is not this one's Error.
    const blip = { message: expect.stringContaining('db_blip') as string };
    const setup = async () => {
      const partner = await newPartner();
      await wallet.adjust(partner.businessId, 10000, 'Top up');
      const customer = await service.createCustomer(partner, { name: 'Cafe' });
      return { partner, input: { ...input, customerBusinessId: customer.businessId } };
    };
    /** The hires table refuses this write until the returned function is called. */
    const breakHires = async (write: 'INSERT' | 'UPDATE') => {
      await ds.query(
        `CREATE TRIGGER broken BEFORE ${write} ON workforce_hires BEGIN INSERT INTO db_blip VALUES (1); END`,
      );
      return () => ds.query('DROP TRIGGER broken');
    };
    const stored = (id: string) => ds.getRepository(WorkforceHire).findOneByOrFail({ id });

    it('a renewal that failed takes no money, changes no date, and works the next time', async () => {
      const { partner, input } = await setup();
      const { hire } = await service.hire(input, partner);
      const renewedTo = new Date(hire.endsAt.getTime() + 30 * 86_400_000);

      auth.update.mockRejectedValueOnce(new Error('db_blip')); // the key
      await expect(service.renew(hire.id, partner)).rejects.toMatchObject(blip);
      const repair = await breakHires('UPDATE'); // the hire
      await expect(service.renew(hire.id, partner)).rejects.toMatchObject(blip);
      await repair();
      expect(await balanceOf(partner)).toBe(10000 - 1800);
      expect((await stored(hire.id)).endsAt).toEqual(hire.endsAt);
      expect(keys.get(hire.id)?.expiresAt).toBe(hire.endsAt.toISOString());

      await expect(service.renew(hire.id, partner)).resolves.toMatchObject({ endsAt: renewedTo });
      expect(await balanceOf(partner)).toBe(10000 - 1800 * 2);
      expect((await stored(hire.id)).wholesaleCharged).toBe(1800 * 2);
      expect(keys.get(hire.id)?.expiresAt).toBe(renewedTo.toISOString());
    });

    it('a hire that could not be saved takes no money and leaves no key', async () => {
      const { partner, input } = await setup();
      const repair = await breakHires('INSERT');
      await expect(service.hire(input, partner)).rejects.toMatchObject(blip);
      await repair();
      expect(await balanceOf(partner)).toBe(10000);
      expect(await ds.getRepository(WalletTransaction).countBy({ type: 'charge' })).toBe(0);
      expect(keys.size).toBe(1); // the partner's own
      await expect(service.hire(input, partner)).resolves.toMatchObject({ hire: { status: 'active' } });
    });

    it('a renewal that failed and was refunded by an older version can be paid again', async () => {
      const { partner, input } = await setup();
      const { hire } = await service.hire(input, partner);
      const reference = `workforce-renew:${hire.id}:${hire.endsAt.toISOString()}`;
      await wallet.spend(partner.businessId, 180_000, 'Renew', reference);
      await wallet.adjust(partner.businessId, 1800, 'Refund');
      await ds.getRepository(WalletTransaction).update({ description: 'Refund' }, { reference: `refund:${reference}` });
      await expect(service.renew(hire.id, partner)).resolves.toBeDefined();
      expect(await balanceOf(partner)).toBe(10000 - 1800 * 2);
    });

    it('a stop during a renewal wins', async () => {
      const { partner, input } = await setup();
      const { hire } = await service.hire(input, partner);
      auth.update.mockImplementationOnce(async () => {
        await ds.getRepository(WorkforceHire).update(hire.id, { stoppedAt: new Date() });
      });
      await expect(service.renew(hire.id, partner)).rejects.toThrow('stopped');
      expect((await stored(hire.id)).stoppedAt).not.toBeNull();
      expect(await balanceOf(partner)).toBe(10000 - 1800);
    });
  });

  it('two hires of the same agent at once: one goes through and is charged, the other is told it runs', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 10000, 'Top up');
    const customer = await service.createCustomer(partner, { name: 'Cafe' });
    const input = { customerBusinessId: customer.businessId, agentId: 'sales', days: 30 };

    const results = await Promise.allSettled([service.hire(input, partner), service.hire(input, partner)]);
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find(r => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    expect(await balanceOf(partner)).toBe(10000 - 1800);
    expect(await ds.getRepository(WorkforceHire).count()).toBe(1);

    // A failed hire does not block the next one.
    await expect(service.hire({ ...input, agentId: 'google', days: 0 }, partner)).rejects.toThrow('days must be');
    await expect(service.hire({ ...input, agentId: 'google' }, partner)).resolves.toBeDefined();
  });

  it('a new partner key revokes the old ones', async () => {
    const partner = await newPartner();
    const [oldId] = [...keys.keys()];
    const fresh = await service.newPartnerKey(partner.id);
    expect(keys.get(oldId)?.revoked).toBe(true);
    expect(keys.get(fresh.id)?.revoked).toBeUndefined();
  });

  it("gives a running hire a new key, only to the hire's own partner", async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 5000, 'Top up');
    const customer = await service.createCustomer(partner, { name: 'Cafe' });
    const { hire } = await service.hire(
      { customerBusinessId: customer.businessId, agentId: 'sales', days: 30 },
      partner,
    );

    expect(await service.newHireKey(hire.id, partner)).toEqual({ hireId: hire.id, apiKey: `new-${hire.id}` });
    expect((await ds.getRepository(WorkforceHire).findOneByOrFail({ id: hire.id })).keyPrefix).toBe('owa_new');
    await expect(service.newHireKey(hire.id, await newPartner())).rejects.toThrow();
    await service.stop(hire.id, partner);
    await expect(service.newHireKey(hire.id, partner)).rejects.toThrow('Only a running hire');
  });

  it('lists partners with customer and active-hire counts', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 5000, 'Top up');
    const customer = await service.createCustomer(partner, { name: 'Cafe' });
    await service.hire({ customerBusinessId: customer.businessId, agentId: 'sales', days: 30 }, partner);
    expect(await service.listPartners()).toEqual([
      expect.objectContaining({ id: partner.id, customerCount: 1, activeHires: 1, walletBalance: 3200 }),
    ]);
  });

  it('renews by the hire length and stops for good', async () => {
    const partner = await newPartner({ agentPrices: { google: 500 } });
    await wallet.adjust(partner.businessId, 2000, 'top-up');
    const customer = await service.createCustomer(partner, { name: 'Cafe' });
    const { hire } = await service.hire(
      { customerBusinessId: customer.businessId, agentId: 'google', days: 30 },
      partner,
    );
    expect(hire.wholesaleCharged).toBe(500); // fixed partner price beats the discount

    const renewed = await service.renew(hire.id, partner);
    expect(renewed.endsAt.getTime() - hire.endsAt.getTime()).toBe(30 * 86_400_000);
    expect(keys.get(hire.id)?.expiresAt).toBe(renewed.endsAt.toISOString());
    expect(await balanceOf(partner)).toBe(1000);

    expect((await service.stop(hire.id, partner)).status).toBe('stopped');
    expect(keys.get(hire.id)?.revoked).toBe(true);
    await expect(service.renew(hire.id, partner)).rejects.toThrow('cannot be renewed');
  });

  describe('a renewal gives the key what its agent has gained since', () => {
    /** Renews a hire whose key was given this list; returns the list after it and what the renewal sent. */
    const renewWith = async (agentId: string, allowedFeatures?: string[] | null) => {
      const { hire } = await service.hire({ customerBusinessId: randomUUID(), agentId, days: 30 }, null);
      const key = keys.get(hire.id)!;
      if (allowedFeatures !== undefined) key.allowedFeatures = allowedFeatures;
      const { endsAt } = await service.renew(hire.id, null);
      const dateOnly = [hire.id, { expiresAt: endsAt.toISOString() }];
      return { features: key.allowedFeatures, sent: auth.update.mock.lastCall, dateOnly };
    };

    it('a team key from before the seller agent gets its features and keeps what was added by hand', async () => {
      const old = [...findAgent('team')!.features.filter(f => !f.startsWith('seller')), 'scraping'];
      expect((await renewWith('team', old)).features).toEqual([...old, 'sellerHub', 'sellerPapers']);
    });

    it('a key that has everything of its own agent gets a new date only', async () => {
      const { features, sent, dateOnly } = await renewWith('sales');
      expect(features).toEqual(['salesAgent', 'campaigns', 'followup']);
      expect(sent).toStrictEqual(dateOnly);
    });

    it.each([
      ['opens everything', null],
      ['is limited to pages', ['/campaigns']],
    ])('a key that %s keeps its list', async (_name, list) => {
      const { features, sent, dateOnly } = await renewWith('team', list);
      expect(features).toEqual(list);
      expect(sent).toStrictEqual(dateOnly);
    });
  });

  it('a repeated requestId returns the first hire and charges once; a running agent cannot be hired twice', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 5000, 'top-up');
    const customer = await service.createCustomer(partner, { name: 'Retry shop' });
    const input = {
      customerBusinessId: customer.businessId,
      agentId: 'sales',
      days: 30,
      requestId: 'order-42',
      source: 'purchase' as const,
      limits: { dailyLeads: 25 },
    };

    const first = await service.hire(input, partner);
    expect(first.apiKey).toMatch(/^raw-/);
    expect(first.hire).toMatchObject({ source: 'purchase', limits: { dailyLeads: 25 }, requestId: 'order-42' });
    const again = await service.hire(input, partner);
    expect(again).toMatchObject({ apiKey: null, replayed: true, hire: { id: first.hire.id } });
    expect(await balanceOf(partner)).toBe(3200); // charged once (1800)

    await expect(service.hire({ ...input, requestId: 'order-43' }, partner)).rejects.toMatchObject({
      status: 409,
      response: { hireId: first.hire.id },
    });
    expect(await balanceOf(partner)).toBe(3200);
    await expect(service.hire({ ...input, requestId: 'x', limits: { 'bad key': 1 } }, partner)).rejects.toThrow(
      'Invalid limit',
    );

    // Once stopped, the agent can be hired again.
    await service.stop(first.hire.id, partner);
    await expect(service.hire({ ...input, requestId: 'order-44' }, partner)).resolves.toMatchObject({
      hire: { status: 'active' },
    });
    expect(audit.logInfo).toHaveBeenCalledWith('workforce_hire_created', expect.anything());
  });

  it('does not sell one agent again while the full team runs; the team may follow a single agent', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 50_000, 'top-up');
    const { businessId } = await service.createCustomer(partner, { name: 'Team shop' });
    const hire = (agentId: string) => service.hire({ customerBusinessId: businessId, agentId, days: 30 }, partner);

    const sales = await hire('sales');
    expect(sales).not.toHaveProperty('notice');
    expect((await hire('team')).notice).toContain('Arjun also runs');
    const before = await balanceOf(partner);
    const refused = await hire('google').catch((err: unknown) => err);
    expect(refused).toMatchObject({ status: 409 });
    expect((refused as Error).message).toContain('part of the Full AI Team');
    // A partner's software renews the hire named here, and the team costs far more than this agent.
    expect((refused as { response: object }).response).not.toHaveProperty('hireId');
    expect(await balanceOf(partner)).toBe(before);
  });

  it('refuses a price list with unknown or repeated entries, and logs what a change replaced', async () => {
    const list = { setupFee: 0, agents: [{ id: 'crm', monthlyPrice: 1200 }], plans: DEFAULT_CATALOG.plans };
    const bad: Array<[object, string]> = [
      [{ agents: [{ id: 'ghost', monthlyPrice: 1 }] }, 'Unknown agent id: ghost'],
      [{ agents: [{ id: 'crm', monthlyPrice: 0 }, ...list.agents] }, 'twice'],
      [{ agents: [] }, 'at least one agent'],
      [{ plans: [list.plans[0], { ...list.plans[0], label: 'Again' }] }, 'same number of days'],
    ];
    for (const [change, message] of bad) {
      await expect(service.saveCatalog({ ...list, ...change })).rejects.toThrow(message);
    }
    expect(await service.savedCatalog()).toBeNull();

    await service.saveCatalog(list);
    await service.saveCatalog({ ...list, agents: [{ id: 'crm', monthlyPrice: 1500 }] });
    const price = (monthlyPrice: number) =>
      expect.objectContaining({ agents: [{ id: 'crm', monthlyPrice }] }) as object;
    expect(audit.logInfo).toHaveBeenLastCalledWith('workforce_prices_changed', {
      metadata: { before: price(1200), after: price(1500) },
    });
  });

  it('deletes only its own customer, and only when no agent runs for it', async () => {
    const [mine, other] = [await newPartner(), await newPartner()];
    await wallet.adjust(mine.businessId, 5000, 'top-up');
    const { businessId } = await service.createCustomer(mine, { name: 'Leaving' });
    const { hire } = await service.hire({ customerBusinessId: businessId, agentId: 'sales', days: 30 }, mine);
    const before = jest.fn(() => Promise.resolve());

    await expect(service.removeCustomer(other, businessId, before)).rejects.toThrow('Customer not found');
    await expect(service.removeCustomer(mine, businessId, before)).rejects.toMatchObject({ status: 409 });
    expect(before).not.toHaveBeenCalled();
    expect(businesses.remove).not.toHaveBeenCalled();

    await service.stop(hire.id, mine);
    await service.removeCustomer(mine, businessId, before);
    expect(before).toHaveBeenCalledTimes(1);
    expect(businesses.remove).toHaveBeenCalledWith(businessId);
  });

  it('charges at least ₹10 for a very cheap agent, and nothing for a free one', () => {
    expect(periodPrice(140, 1, DEFAULT_CATALOG.plans)).toBe(10);
    expect(periodPrice(0, 30, DEFAULT_CATALOG.plans)).toBe(0);
  });

  it('an expired hire is not renewed while a newer one of the same agent runs', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 50_000, 'top-up');
    const { businessId } = await service.createCustomer(partner, { name: 'Came back' });
    const hire = () => service.hire({ customerBusinessId: businessId, agentId: 'sales', days: 30 }, partner);
    const old = (await hire()).hire;
    await ds.getRepository(WorkforceHire).update(old.id, { endsAt: new Date(Date.now() - 86_400_000) });
    const current = (await hire()).hire;
    const before = await balanceOf(partner);

    const conflict = { status: 409, response: { hireId: current.id } };
    await expect(service.renew(old.id, partner)).rejects.toMatchObject(conflict);
    await expect(service.editHire(old.id, { endsAt: '2030-01-01T00:00:00.000Z' })).rejects.toMatchObject(conflict);
    expect(await balanceOf(partner)).toBe(before);

    await service.stop(current.id, partner);
    expect((await service.renew(old.id, partner)).status).toBe('active');
  });

  it('renews by a chosen number of days and charges for those days', async () => {
    const partner = await newPartner({ agentPrices: { google: 600 } });
    await wallet.adjust(partner.businessId, 20_000, 'top-up');
    const customer = await service.createCustomer(partner, { name: 'Yearly shop' });
    const { hire } = await service.hire(
      { customerBusinessId: customer.businessId, agentId: 'google', days: 30 },
      partner,
    );
    const before = await balanceOf(partner);

    const renewed = await service.renew(hire.id, partner, 365);
    expect(renewed.endsAt.getTime() - hire.endsAt.getTime()).toBe(365 * 86_400_000);
    expect(before - (await balanceOf(partner))).toBe(
      periodPrice(600, 365, DEFAULT_CATALOG.plans), // annual discount applies to the 365 days
    );
    expect(renewed.days).toBe(30); // the hire keeps its own plan length for later default renewals
    await expect(service.renew(hire.id, partner, 0)).rejects.toThrow('days must be 1 to 3650');
  });

  it('a repeated renewal with the same requestId extends and charges once', async () => {
    const partner = await newPartner();
    await wallet.adjust(partner.businessId, 10_000, 'top-up');
    const customer = await service.createCustomer(partner, { name: 'Retry shop' });
    const { hire } = await service.hire(
      { customerBusinessId: customer.businessId, agentId: 'sales', days: 30 },
      partner,
    );
    const renew = (requestId: string) => service.renew(hire.id, partner, undefined, requestId);
    const after = (months: number) => new Date(hire.endsAt.getTime() + months * 30 * 86_400_000);

    // A double click, then a retry after a timeout.
    const both = await Promise.all([renew('r-1'), renew('r-1')]);
    expect(both.map(r => r.endsAt)).toEqual([after(1), after(1)]);
    expect(await renew('r-1')).toMatchObject({ endsAt: after(1), replayed: true });
    expect(await balanceOf(partner)).toBe(10_000 - 1800 * 2);

    expect((await renew('r-2')).endsAt).toEqual(after(2));
    expect(await balanceOf(partner)).toBe(10_000 - 1800 * 3);
    // Also the first id again, after another renewal and after a stop.
    await service.stop(hire.id, partner);
    expect(await renew('r-1')).toMatchObject({ endsAt: after(2), status: 'stopped', replayed: true });

    // In test mode nothing is charged, but the days are added once too.
    await service.setBilling(false);
    const free = await service.hire({ customerBusinessId: customer.businessId, agentId: 'google', days: 5 }, partner);
    const first = await service.renew(free.hire.id, partner, undefined, 'r-1');
    expect((await service.renew(free.hire.id, partner, undefined, 'r-1')).endsAt).toEqual(first.endsAt);
    expect(await balanceOf(partner)).toBe(10_000 - 1800 * 3);
  });

  it('accepts a requestId on a partner renewal only', async () => {
    expect(await errorsOf(PartnerRenewDto, { days: 30, requestId: 'order-7' })).toBe(0);
    expect(await errorsOf(PartnerRenewDto, {})).toBe(0);
    expect(await errorsOf(PartnerRenewDto, { requestId: 'no spaces' })).toBeGreaterThan(0);
    expect(await errorsOf(RenewDto, { requestId: 'order-7' })).toBeGreaterThan(0); // not silently ignored
  });

  it.each([
    ['suspended', { isActive: false }],
    ['deleted', null],
  ])('the partner API refuses a partner whose business is %s', async (_name, business) => {
    const request = { apiKey: { businessId: 'b', role: 'operator' } };
    const context = {
      getHandler: () => () => undefined,
      getClass: () => PartnerController,
      switchToHttp: () => ({ getRequest: () => request }),
    } as never;
    const guard = (found: unknown) =>
      new BusinessScopeGuard(new Reflector(), { findOne: () => Promise.resolve(found) } as never).canActivate(context);
    await expect(guard(business)).rejects.toMatchObject({ status: 403 });
    await expect(guard({ isActive: true })).resolves.toBe(true);
  });

  it('keeps partners apart and enforces every live limit', async () => {
    const a = await newPartner({ allowedAgents: ['google'] });
    const b = await newPartner();
    await wallet.adjust(a.businessId, 10_000, 'top-up');
    const mine = await service.createCustomer(a, { name: 'Mine' });
    const theirs = await service.createCustomer(b, { name: 'Theirs' });

    await expect(
      service.hire({ customerBusinessId: theirs.businessId, agentId: 'google', days: 30 }, a),
    ).rejects.toThrow('Customer not found');
    await expect(service.hire({ customerBusinessId: mine.businessId, agentId: 'sales', days: 30 }, a)).rejects.toThrow(
      'not set up to sell',
    );
    const { hire } = await service.hire({ customerBusinessId: mine.businessId, agentId: 'google', days: 30 }, a);
    await expect(service.stop(hire.id, b)).rejects.toThrow('Hire not found');

    await service.createCustomer(a, { name: 'Second' });
    await expect(service.createCustomer(a, { name: 'Third' })).rejects.toThrow('Customer limit reached (2)');
    const roomy = await service.updatePartner(b.id, { maxCustomers: 5 });
    await service.createCustomer(roomy, { name: 'Dup', externalId: 'x' });
    await expect(service.createCustomer(roomy, { name: 'Dup', externalId: 'x' })).rejects.toThrow('already exists');

    const paused = await service.updatePartner(a.id, { isActive: false, maxCustomers: 5 });
    await expect(service.createCustomer(paused, { name: 'Late' })).rejects.toThrow('paused');
    await expect(service.renew(hire.id, paused)).rejects.toThrow('paused');
    await expect(service.updatePartner(a.id, { agentPrices: { nope: 1 } })).rejects.toThrow('Unknown agent id');
    await expect(service.updatePartner(a.id, { agentPrices: { google: -5 } })).rejects.toThrow('Agent prices');
  });

  it('pricing off = free test hires and renewals; switching it on charges again', async () => {
    expect(await service.billingEnabled()).toBe(true); // on unless the admin switches it off
    const partner = await newPartner();
    const customer = await service.createCustomer(partner, { name: 'Test shop' });

    await service.setBilling(false);
    expect((await service.partnerOverview(partner)).billingEnabled).toBe(false);
    const calling = (days: number) =>
      service.hire({ customerBusinessId: customer.businessId, agentId: 'calling', days }, partner);
    await expect(calling(31)).rejects.toThrow('at most 30 days');
    const { hire } = await calling(20);
    expect(hire.wholesaleCharged).toBe(0);
    await service.renew(hire.id, partner, 5);
    // Neither do many free renewals add up to a long hire.
    await expect(service.renew(hire.id, partner, 20)).rejects.toThrow('at most 30 days');
    expect(await balanceOf(partner)).toBe(0);

    await service.setBilling(true);
    await expect(service.renew(hire.id, partner)).rejects.toThrow('Not enough wallet balance');
  });

  it('only a partner business key is a partner', async () => {
    const partner = await newPartner();
    await expect(service.partnerForKey({ businessId: partner.businessId } as never)).resolves.toMatchObject({
      id: partner.id,
    });
    await expect(service.partnerForKey({ businessId: randomUUID() } as never)).rejects.toThrow('not a partner key');
    await expect(service.partnerForKey({ businessId: null } as never)).rejects.toThrow('not a partner key');
  });

  it('admin hires are free and record the customer price', async () => {
    const id = randomUUID();
    const { hire } = await service.hire(
      { customerBusinessId: id, agentId: 'team', days: 365, price: 99_990, setupFee: 1999 },
      null,
    );
    expect(hire).toMatchObject({
      partnerId: null,
      price: 99_990,
      setupFee: 1999,
      wholesaleCharged: 0,
      customerName: 'Direct customer',
    });
    const edited = await service.editHire(hire.id, { price: 90_000, endsAt: '2030-01-01T00:00:00.000Z' });
    expect(edited.price).toBe(90_000);
    expect(keys.get(hire.id)?.expiresAt).toBe('2030-01-01T00:00:00.000Z');
  });
});

describe('AddWorkforcePartners migration', () => {
  it('copies hires the dashboard kept in business settings', async () => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [WorkforceHire] });
    await ds.initialize();
    await ds.query('CREATE TABLE businesses (id varchar PRIMARY KEY, settings text)');
    const old = {
      id: randomUUID(),
      agentId: 'sales',
      keyPrefix: 'owa_ab',
      months: 3,
      price: 8550,
      setupFee: 0,
      startsAt: '2026-11-30T10:00:00.000Z',
      endsAt: '2027-02-28T10:00:00.000Z',
    };
    await ds.query('INSERT INTO businesses (id, settings) VALUES (?, ?), (?, ?), (?, ?)', [
      'b1',
      JSON.stringify({ agentHires: [old], theme: 'dark' }),
      'b2',
      null,
      'b3',
      '{broken',
    ]);
    const qr = ds.createQueryRunner();
    await new AddWorkforcePartners1790700000000().up(qr);
    await new AddWorkforceHireTracking1790800000000().up(qr);
    await new AddWorkforceAdminLimits1791000000000().up(qr);
    await qr.release();
    const rows = await ds.getRepository(WorkforceHire).find();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: old.id, customerBusinessId: 'b1', days: 90, price: 8550, partnerId: null });
    expect(rows[0].endsAt.toISOString()).toBe(old.endsAt);
    await ds.destroy();
  });
});
