import { DataSource, Repository } from 'typeorm';
import { DocumentExpiryService } from './document-expiry.service';
import { SellerAlert } from './entities/seller-alert.entity';
import { SellerDocument } from './entities/seller-document.entity';
import { SellerAlertsService } from './insights/seller-alerts.service';
import { SellerDocumentsService } from './seller-documents.service';
import { SellerTickService } from './seller-tick.service';

const EXPIRES = '2027-01-31';
/** Noon in India, so many days before the paper expires. */
const daysBefore = (days: number) => new Date(Date.parse(`${EXPIRES}T12:00:00+05:30`) - days * 86_400_000);

describe('DocumentExpiryService (SQLite)', () => {
  let ds: DataSource;
  let repo: Repository<SellerDocument>;
  let alerts: SellerAlertsService;
  let raise: jest.SpyInstance<ReturnType<SellerAlertsService['raise']>, Parameters<SellerAlertsService['raise']>>;
  let suspendedIds: jest.Mock;
  let ticks: SellerTickService;
  let service: DocumentExpiryService;

  const add = (over: Partial<SellerDocument> = {}) =>
    repo.save(repo.create({ businessId: 'biz-a', type: 'fssai', expiresOn: EXPIRES, ...over }));
  const sent = () => raise.mock.calls.map(([businessId, [alert]]) => ({ businessId, ...alert }));
  const titles = () => sent().map(a => a.text.split('. ')[0]);
  /** The next alert cannot be saved. */
  const failOnce = () =>
    jest.spyOn(ds.getRepository(SellerAlert), 'insert').mockRejectedValueOnce(new Error('database is locked'));
  const stage = async (id: string) => (await repo.findOneByOrFail({ id })).notifiedStage;

  beforeEach(async () => {
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerAlert, SellerDocument],
      synchronize: true,
    }).initialize();
    repo = ds.getRepository(SellerDocument);
    alerts = new SellerAlertsService(ds.getRepository(SellerAlert), { notify: jest.fn() } as never);
    raise = jest.spyOn(alerts, 'raise');
    suspendedIds = jest.fn().mockResolvedValue([]);
    ticks = new SellerTickService();
    service = new DocumentExpiryService(repo, alerts, { suspendedIds } as never, ticks);
  });

  afterEach(() => ds.destroy());

  it('warns once 30 days, once 7 days and once 1 day before the date, and once after it', async () => {
    const { id } = await add();
    await add({ type: 'iec', expiresOn: null });

    expect(await service.tick(daysBefore(31))).toBe(0);
    expect(await service.tick(daysBefore(30))).toBe(1);
    expect(await stage(id)).toBe(30);
    expect(await service.tick(daysBefore(30))).toBe(0);
    expect(await service.tick(daysBefore(8))).toBe(0);
    expect(await service.tick(daysBefore(7))).toBe(1);
    expect(await stage(id)).toBe(7);
    expect(await service.tick(daysBefore(2))).toBe(0);
    expect(await service.tick(daysBefore(1))).toBe(1);
    expect(await stage(id)).toBe(1);
    expect(await service.tick(daysBefore(0))).toBe(0);
    expect(await service.tick(daysBefore(-1))).toBe(1);
    expect(await stage(id)).toBe(0);
    expect(await service.tick(daysBefore(-2))).toBe(0);
    expect(titles()).toEqual([
      'FSSAI licence expires on 31-01-2027',
      'FSSAI licence expires on 31-01-2027',
      'FSSAI licence expires on 31-01-2027',
      'FSSAI licence expired on 31-01-2027',
    ]);
    expect(sent().map(a => a.level)).toEqual(['warning', 'error', 'error', 'error']);
  });

  it('counts days in India: the day changes there while it is still yesterday in UTC', async () => {
    await add({ notifiedStage: 1 });
    expect(await service.tick(new Date('2027-01-31T18:29:00Z'))).toBe(0);
    expect(await service.tick(new Date('2027-01-31T18:31:00Z'))).toBe(1);
  });

  it('names the kind of paper, and gives neither its label nor its number', async () => {
    const mine = await add({ label: 'Asha kitchen', number: '10012022000123' });
    const other = await add({ businessId: 'biz-b', type: 'other', expiresOn: '2027-02-01' });
    await service.tick(daysBefore(5));
    expect(sent()).toEqual([
      {
        businessId: 'biz-a',
        key: `paper:${mine.id}:2027-01-31:7`,
        level: 'error',
        text: 'FSSAI licence expires on 31-01-2027. Renew it and update it in Documents.',
        link: 'documents',
      },
      {
        businessId: 'biz-b',
        key: `paper:${other.id}:2027-02-01:7`,
        level: 'error',
        text: 'Other paper expires on 01-02-2027. Renew it and update it in Documents.',
        link: 'documents',
      },
    ]);
  });

  it('gives a paper first seen after its date exactly one warning', async () => {
    await add();
    expect(await service.tick(daysBefore(-100))).toBe(1);
    expect(await service.tick(daysBefore(-100))).toBe(0);
    expect(titles()).toEqual(['FSSAI licence expired on 31-01-2027']);
  });

  it('sends nothing else when the last warning fails, and exactly one at the next run', async () => {
    const { id } = await add();
    failOnce();
    expect(await service.tick(daysBefore(-1))).toBe(0);
    expect(raise).toHaveBeenCalledTimes(1);
    expect(await stage(id)).toBeNull();

    expect(await service.tick(daysBefore(-1))).toBe(1);
    expect(await service.tick(daysBefore(-1))).toBe(0);
    expect(titles()).toEqual(['FSSAI licence expired on 31-01-2027', 'FSSAI licence expired on 31-01-2027']);
  });

  it('marks a paper as warned when only the mark was lost, and does not raise the alert again', async () => {
    const { id } = await add();
    await service.tick(daysBefore(5));
    await repo.update(id, { notifiedStage: null });
    await service.tick(daysBefore(5));
    expect([await stage(id), await ds.getRepository(SellerAlert).count()]).toEqual([7, 1]);
  });

  it('starts again for a changed date', async () => {
    const { id } = await add();
    await service.tick(daysBefore(-1));
    await new SellerDocumentsService(repo, {} as never, { logInfo: jest.fn() } as never).update('biz-a', id, {
      type: 'fssai',
      expiresOn: '2027-02-20',
    });
    expect(await service.tick(daysBefore(-1))).toBe(1);
    expect(titles()[1]).toBe('FSSAI licence expires on 20-02-2027');
  });

  it('does not write back a date the customer changed while the warning was sent', async () => {
    const { id } = await add();
    raise.mockImplementationOnce(async (_businessId, wanted) => {
      await repo.update(id, { expiresOn: '2028-01-31', notifiedStage: null });
      return wanted;
    });
    await service.tick(daysBefore(5));
    expect(await repo.findOneByOrFail({ id })).toMatchObject({ expiresOn: '2028-01-31', notifiedStage: null });
  });

  it('leaves out suspended businesses, warned before or not', async () => {
    await add();
    await add({ type: 'iec', notifiedStage: 30 });
    await add({ businessId: 'biz-b' });
    suspendedIds.mockResolvedValue(['biz-a']);
    expect(await service.tick(daysBefore(5))).toBe(1);
    expect(sent().map(a => a.businessId)).toEqual(['biz-b']);

    suspendedIds.mockResolvedValue([]);
    expect(await service.tick(daysBefore(5))).toBe(2);
  });

  it("sends nothing once Nidhi's hire has ended, and does not take the paper up again", async () => {
    const { id } = await add();
    let ended = true;
    const planEnded = jest.fn(() => Promise.resolve(ended));
    Object.assign(service, { limits: { planEnded } });
    expect(await service.tick(daysBefore(5))).toBe(0);
    expect(planEnded).toHaveBeenCalledWith('biz-a', 'seller');
    expect(raise).not.toHaveBeenCalled();
    expect(await stage(id)).toBe(7);

    ended = false;
    expect(await service.tick(daysBefore(-1))).toBe(1);
    expect(titles()).toEqual(['FSSAI licence expired on 31-01-2027']);
  });

  it('goes on after one paper that fails', async () => {
    await add({ expiresOn: '2027-01-30' });
    await add({ type: 'iec' });
    failOnce();
    expect(await service.tick(daysBefore(5))).toBe(1);
    expect(titles()).toEqual(['FSSAI licence expires on 30-01-2027', 'Import Export Code (IEC) expires on 31-01-2027']);
  });

  it('runs with the background work, also from the cron address: at the first tick, then once an hour', async () => {
    const tick = jest.spyOn(service, 'tick').mockResolvedValue(0);
    service.onModuleInit();
    const start = Date.now();
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      for (const [minutes, checks] of [
        [0, 1],
        [1, 1],
        [59, 1],
        [60, 2],
        [61, 2],
      ]) {
        jest.setSystemTime(start + minutes * 60_000);
        await ticks.runAll();
        expect([minutes, tick.mock.calls.length]).toEqual([minutes, checks]);
      }
    } finally {
      jest.useRealTimers();
    }
  });
});
