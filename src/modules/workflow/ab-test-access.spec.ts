import { DataSource } from 'typeorm';
import { AbTestController } from './ab-test.controller';
import { AbTestService } from './ab-test.service';
import { AbTest } from './entities/ab-test.entity';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const me = { businessId: 'mine' };
const other = { businessId: 'theirs' };
const variant = (id: string, weight: number) => ({ id, name: id, weight, config: {} });
const BODY = { name: 'Offer text', variants: [variant('a', 50), variant('b', 50)] } as never;

describe('A/B tests stay inside their own business', () => {
  let ds: DataSource;
  let tests: AbTestController;

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [AbTest], synchronize: true });
    await ds.initialize();
    tests = new AbTestController(new AbTestService(ds.getRepository(AbTest)));
  });

  afterEach(() => ds.destroy());

  it("an id of another business is 'not found' on every route", async () => {
    const { id } = await tests.create(me, BODY);
    const calls: Array<() => Promise<unknown>> = [
      () => tests.findOne(other, id),
      () => tests.update(other, id, { name: 'stolen' }),
      () => tests.start(other, id),
      () => tests.complete(other, id),
      () => tests.remove(other, id),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow('not found');
    expect(await tests.findAll(other)).toEqual([]);
    expect(await tests.findAll(me)).toMatchObject([{ id, name: 'Offer text', status: 'draft' }]);
  });

  it('runs from draft to done, and refuses weights that are not 100%', async () => {
    const half = { variants: [variant('a', 50)] } as never;
    await expect(tests.create(me, half)).rejects.toThrow('sum to 100');
    const { id } = await tests.create(me, BODY);
    await expect(tests.update(me, id, half)).rejects.toThrow('sum to 100');
    await expect(tests.complete(me, id)).rejects.toThrow('running');
    expect(await tests.start(me, id)).toMatchObject({ status: 'running', results: { a: { sent: 0 }, b: { sent: 0 } } });
    await expect(tests.start(me, id)).rejects.toThrow('draft or paused');
    expect(await tests.complete(me, id)).toMatchObject({ status: 'completed', winningVariantId: null });
    await tests.remove(me, id);
    expect(await tests.findAll(me)).toEqual([]);
  });
});
