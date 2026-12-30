import { ConflictException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { StorageService } from '../../common/storage/storage.service';
import { WorkforceHire } from '../ai-workforce/entities/workforce-hire.entity';
import { AuthService } from '../auth/auth.service';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { UserAccount } from '../auth/entities/user-account.entity';
import { BusinessService } from '../business/business.service';
import { Business } from '../business/entities/business.entity';
import { trialEndOf } from '../business/trial';
import { Session, SessionStatus } from '../session/entities/session.entity';
import { TrialService } from './trial.service';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('trials', () => {
  let data: DataSource;
  let main: DataSource;
  let trials: TrialService;
  let businesses: BusinessService;
  const auth = {
    createApiKey: jest.fn(async (dto: { name: string; expiresAt: string; businessId: string }) => ({
      apiKey: await saveKey(dto.businessId, new Date(dto.expiresAt), dto),
      rawKey: 'raw',
    })),
    delete: jest.fn((id: string) => main.getRepository(ApiKey).delete({ id })),
  };
  const stopNumber = jest.fn((id: string) =>
    data.getRepository(Session).update({ id }, { status: SessionStatus.DISCONNECTED }),
  );
  let n = 0;
  const saveKey = (businessId: string, expiresAt: Date | null, extra: object = {}) =>
    main
      .getRepository(ApiKey)
      .save({ name: 'key', keyHash: `hash-${++n}`, keyPrefix: 'owa', ...extra, businessId, expiresAt } as ApiKey);
  const workspace = (id: string) => data.getRepository(Business).findOneBy({ id });
  const start = async () => {
    const { apiKey, workspace: w } = await trials.start({
      name: 'Rahul',
      pages: ['/leads', '/leads', '/sessions'],
      expiresAt: new Date(Date.now() + HOUR).toISOString(),
    });
    return { id: w.id, keyId: apiKey.id };
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    data = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, Session, WorkforceHire],
      synchronize: true,
    });
    main = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ApiKey, UserAccount],
      synchronize: true,
    });
    await Promise.all([data.initialize(), main.initialize()]);
    businesses = new BusinessService(
      data.getRepository(Business),
      {} as never,
      main.getRepository(ApiKey),
      data.getRepository(Session),
      {
        get: (token: unknown) =>
          token === StorageService
            ? { iterateFiles: () => [] }
            : { delete: (id: string) => data.getRepository(Session).delete({ id }) },
      } as never,
    );
    trials = new TrialService(
      data,
      main,
      businesses,
      auth as unknown as AuthService,
      {
        get: () => ({ stop: stopNumber }),
      } as never,
    );
  });
  afterEach(() => Promise.all([data.destroy(), main.destroy()]));

  it('gives a key for the chosen pages in a new empty workspace of its own', async () => {
    const owner = await businesses.getOrCreateDefaultBusiness();
    const first = await start();
    expect(auth.createApiKey).toHaveBeenCalledWith(
      expect.objectContaining({
        businessId: first.id,
        role: ApiKeyRole.OPERATOR,
        allowedFeatures: ['/leads', '/sessions'],
      }),
    );
    expect(first.id).not.toBe(owner.id);
    expect((await start()).id).not.toBe(first.id);
    expect((await workspace(first.id))?.settings).toMatchObject({ maxSessions: 1 });
  });

  it('refuses a trial that is already over, and leaves no workspace behind when the key fails', async () => {
    const pages = ['/leads'];
    await expect(trials.start({ name: 'Rahul', pages, expiresAt: '2020-01-01T00:00:00Z' })).rejects.toThrow('future');
    auth.createApiKey.mockRejectedValueOnce(new Error('no key'));
    await expect(start()).rejects.toThrow('no key');
    expect(await data.getRepository(Business).count()).toBe(0);
  });

  it('closes the workspace and stops its number at the end, and erases it a week later', async () => {
    const customer = await businesses.create({ name: 'Real customer' });
    const { id } = await start();
    for (const businessId of [id, customer.id]) {
      await data.getRepository(Session).save({ name: `n-${businessId}`, businessId, status: SessionStatus.READY });
    }

    await trials.sweep(Date.now() + HOUR / 2);
    expect(await workspace(id)).toMatchObject({ isActive: true });
    expect(stopNumber).not.toHaveBeenCalled();

    await trials.sweep(Date.now() + HOUR + 1000);
    await trials.sweep(Date.now() + 2 * HOUR);
    expect(await workspace(id)).toMatchObject({ isActive: false, plan: 'trial' });
    expect(stopNumber).toHaveBeenCalledTimes(1);

    await trials.sweep(Date.now() + 8 * DAY);
    expect(await workspace(id)).toBeNull();
    expect(await main.getRepository(ApiKey).countBy({ businessId: id })).toBe(0);

    // Nobody else's workspace or number is touched.
    expect(await workspace(customer.id)).toMatchObject({ isActive: true });
    expect((await data.getRepository(Session).find()).map(s => [s.businessId, s.status])).toEqual([
      [customer.id, SessionStatus.READY],
    ]);
  });

  it('ends early when the owner revokes the key, but not when the server lost its keys', async () => {
    const revoked = await start();
    const lost = await start();
    await main.getRepository(ApiKey).update({ id: revoked.keyId }, { isActive: false });
    await main.getRepository(ApiKey).delete({ id: lost.keyId });
    await trials.sweep();
    expect(await workspace(revoked.id)).toMatchObject({ isActive: false });
    expect(await workspace(lost.id)).toMatchObject({ isActive: true });
  });

  it('keeps the workspace for good when the person buys, however the owner does it', async () => {
    const keep: Record<string, (id: string) => Promise<unknown>> = {
      'a longer key': id => saveKey(id, new Date(Date.now() + 30 * DAY)),
      'a key without an end': id => saveKey(id, null),
      'a login': id =>
        main
          .getRepository(UserAccount)
          .save({ loginId: `l-${id}`, name: 'x', passwordHash: 'x', businessId: id } as UserAccount),
      'an agent': id =>
        data.getRepository(WorkforceHire).save({
          id: `hire-${id}`,
          customerBusinessId: id,
          agentId: 'whatsapp',
          keyPrefix: 'owa',
          days: 1,
          price: 0,
          setupFee: 0,
          wholesaleCharged: 0,
          startsAt: new Date(),
          endsAt: new Date(Date.now() + DAY),
        } as WorkforceHire),
      'switching it on again': async id => {
        await trials.sweep(Date.now() + 2 * HOUR);
        expect(await workspace(id)).toMatchObject({ isActive: false });
        await businesses.update(id, { isActive: true });
      },
    };
    for (const [how, buy] of Object.entries(keep)) {
      const { id } = await start();
      await buy(id);
      await trials.sweep(Date.now() + 2 * HOUR);
      expect([how, await workspace(id)]).toEqual([
        how,
        expect.objectContaining({ isActive: true, plan: 'free', settings: {} }),
      ]);
      // Also when the server loses its keys later.
      await main.getRepository(ApiKey).clear();
      await trials.sweep(Date.now() + 1000 * DAY);
      expect([how, await workspace(id)]).toEqual([how, expect.objectContaining({ isActive: true })]);
    }
  });

  it('keeps, switched off, the workspace of a person who has money in it', async () => {
    const { id } = await start();
    jest.spyOn(businesses, 'remove').mockRejectedValue(new ConflictException('wallet'));
    await trials.sweep(Date.now() + 8 * DAY);
    expect(await workspace(id)).toMatchObject({ isActive: false, plan: 'free' });
  });

  it("never touches a real customer whose plan is only named 'trial'", async () => {
    const customer = await businesses.create({ name: 'Real', plan: 'trial', settings: { maxSessions: 9 } });
    expect(trialEndOf(customer)).toBeNull();
    await trials.sweep(Date.now() + 1000 * DAY);
    expect(await workspace(customer.id)).toMatchObject({ isActive: true, settings: { maxSessions: 9 } });
  });
});
