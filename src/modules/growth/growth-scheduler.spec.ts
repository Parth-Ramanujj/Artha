import { DataSource } from 'typeorm';
import { Deal, DealStage } from '../conversation/entities/deal.entity';
import { GrowthSchedulerService } from './growth-scheduler.service';
import type { GrowthGreetingLog, GrowthSettings } from './entities/growth.entity';

// 10:00 in India on 5 March.
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 2, 5, h, m) - 5.5 * 3_600_000);

/** One birthday today at 10:00; `online` and `fail` can be changed between ticks. */
function setup() {
  const world = { online: true, fail: false, sent: 0, ifItStopsNow: null as Date | null };
  const settings = {
    id: 'g',
    businessId: 'b',
    sessionId: 's',
    timezone: 'Asia/Kolkata',
    greetingsEnabled: true,
    greetingTime: '10:00',
    greetingsNextRunAt: at(10),
    greetingsLastError: null,
    birthdayText: 'Happy birthday {name}',
    anniversaryText: '',
    winbackDays: 0,
    winbackText: '',
    dailySendCap: 50,
  } as unknown as GrowthSettings;
  const logs: GrowthGreetingLog[] = [];
  const service = new GrowthSchedulerService(
    {
      find: ({ where }: { where: { greetingsEnabled?: boolean } }) =>
        Promise.resolve(where.greetingsEnabled && settings.greetingsNextRunAt! <= clock.now ? [{ ...settings }] : []),
      update: (_id: unknown, patch: object) => Promise.resolve({ ...Object.assign(settings, patch), affected: 1 }),
    } as never,
    {
      count: () => Promise.resolve(0),
      findOne: () => Promise.resolve(logs[0] ? { ...logs[0] } : null),
      create: (l: object) => l,
      save: (l: GrowthGreetingLog) => {
        logs[0] = { ...logs[0], ...l, id: 'l', createdAt: logs[0]?.createdAt ?? clock.now };
        return Promise.resolve(logs[0]);
      },
      update: (_id: string, patch: object) => Promise.resolve(Object.assign(logs[0], patch)),
    } as never,
    { find: () => Promise.resolve([{ waContactId: '919@c.us', name: 'Asha', birthday: '03-05' }]) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {
      sendText: () => {
        world.ifItStopsNow = settings.greetingsNextRunAt;
        return world.fail ? Promise.reject(new Error('no connection')) : Promise.resolve(world.sent++);
      },
    } as never,
    { isOptedOut: () => Promise.resolve(false) } as never,
    {} as never,
    { get: () => (world.online ? { getStatus: () => 'ready' } : undefined) } as never,
  );
  const clock = { now: at(10) };
  const tick = async (now: Date) => {
    clock.now = now;
    const done = service.tick(now);
    await jest.advanceTimersByTimeAsync(2_000);
    await done;
  };
  return { world, settings, logs, tick, service };
}

describe('greeting scheduler', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('waits for an offline number and sends the same day, once', async () => {
    const { world, settings, tick } = setup();
    world.online = false;
    await tick(at(10));
    expect(world.sent).toBe(0);
    expect(settings.greetingsLastError).toMatch(/not connected/);
    world.online = true;
    await tick(at(12));
    await tick(at(13));
    expect(world.sent).toBe(1);
    expect(settings.greetingsLastError).toBeNull();
  });

  it("sends no greeting once Mira's hire has ended, and looks again tomorrow", async () => {
    const { world, settings, tick, service } = setup();
    const planEnded = jest.fn().mockResolvedValue(true);
    Object.assign(service, { limits: { planEnded } });
    await tick(at(10));
    expect(planEnded).toHaveBeenCalledWith(settings.businessId, 'social');
    expect(world.sent).toBe(0);
    expect(settings.greetingsNextRunAt).toEqual(at(34));
  });

  it('tries a failed greeting again an hour later, for three hours', async () => {
    const { world, settings, logs, tick } = setup();
    world.fail = true;
    await tick(at(10));
    expect(logs[0].status).toBe('failed');
    expect(settings.greetingsNextRunAt).toEqual(at(11));
    world.fail = false;
    await tick(at(11));
    expect(world.sent).toBe(1);
    expect(logs[0]).toMatchObject({ status: 'sent', error: null });

    const second = setup();
    second.world.fail = true;
    for (const h of [10, 11, 12, 13]) await second.tick(at(h));
    expect(second.settings.greetingsNextRunAt).toEqual(new Date(at(10).getTime() + 86_400_000));
  });

  it('does not send in the night when the number returns after midnight', async () => {
    const { world, settings, tick } = setup();
    world.online = false;
    await tick(at(10));
    world.online = true;
    await tick(at(24, 5));
    expect(world.sent).toBe(0);
    expect(settings.greetingsNextRunAt).toEqual(at(34));
  });

  it('goes on the same day when the server stops half-way, and waits for tomorrow once it is done', async () => {
    const { world, settings, tick } = setup();
    await tick(at(10));
    expect(world.ifItStopsNow).toEqual(at(11));
    expect(settings.greetingsNextRunAt).toEqual(at(34));
  });

  it('a retry never falls after midnight, when it would be the next day too early', async () => {
    const { world, settings, tick } = setup();
    world.online = false;
    await tick(at(10));
    Object.assign(world, { online: true, fail: true });
    Object.assign(settings, { greetingTime: '22:00' });
    await tick(at(23, 30));
    expect(settings.greetingsNextRunAt).toEqual(at(46));
    expect(settings.greetingsLastError).not.toMatch(/in an hour/);
  });
});

describe('daily summary', () => {
  it('counts a won deal on the day it was won, not when it is edited later', async () => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [Deal], synchronize: true });
    await ds.initialize();
    const deals = ds.getRepository(Deal);
    const add = async (amount: number, stageChangedAt: Date | null, updatedAt: Date, stage = DealStage.WON) => {
      const deal = { businessId: 'b', title: 'T', contactName: 'R', contactPhone: '9', amount, stage, stageChangedAt };
      const { id } = await deals.save(deals.create(deal));
      await deals.update(id, { updatedAt });
    };
    const longAgo = new Date('2026-01-01T06:00:00Z');
    await add(1, at(9), at(9));
    await add(10, longAgo, at(9)); // only a note was corrected today
    await add(100, null, at(9)); // saved before the stage date existed
    await add(1000, null, longAgo);
    await add(10_000, at(9), at(9), DealStage.LOST);

    const empty = { find: () => Promise.resolve([]), count: () => Promise.resolve(0) };
    const query = { where: () => query, andWhere: () => query, getCount: () => Promise.resolve(0) };
    const stub = { ...empty, createQueryBuilder: () => query };
    const service = Object.assign(Object.create(GrowthSchedulerService.prototype) as object, {
      sessions: stub,
      leads: stub,
      deals,
      conversations: stub,
      feedback: stub,
      messages: stub,
    }) as unknown as GrowthSchedulerService;
    const facts = await service.buildFacts({ businessId: 'b', timezone: 'Asia/Kolkata' } as GrowthSettings, at(20));
    await ds.destroy();

    expect(facts).toMatchObject({ dealsWon: 2, wonAmount: 101 });
  });
});
