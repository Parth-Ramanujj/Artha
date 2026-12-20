import { ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import { Session } from '../session/entities/session.entity';
import { Business } from './entities/business.entity';
import { CreateBusinessDto } from './dto/create-business.dto';
import { UpdateBusinessDto } from './dto/update-business.dto';
import { assertNumberLimit } from './number-limit';

// FUNC-05: "max sessions" and the plan were saved but never used: maxSessions=1 still made three numbers.
describe('Plan limits of a business', () => {
  let ds: DataSource;
  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, Session],
      synchronize: true,
    });
    await ds.initialize();
  });
  afterEach(() => ds.destroy());

  const business = (slug: string, settings: Record<string, unknown> | null) =>
    ds.getRepository(Business).save({ name: slug, slug, settings });

  it('refuses a number past the limit, and allows up to it', async () => {
    const b = await business('shop', { maxSessions: 2 });
    await expect(assertNumberLimit(ds, b.id)).resolves.toBeUndefined();
    await ds.getRepository(Session).save({ name: 'n1', businessId: b.id });
    await expect(assertNumberLimit(ds, b.id)).resolves.toBeUndefined();
    await ds.getRepository(Session).save({ name: 'n2', businessId: b.id });
    await expect(assertNumberLimit(ds, b.id)).rejects.toThrow(ForbiddenException);
  });

  it('has no limit when none is set, and none for the Default business', async () => {
    const free = await business('free-shop', null);
    const def = await business('default', { maxSessions: 1 });
    await ds.getRepository(Session).save({ name: 'd1', businessId: def.id });
    await expect(assertNumberLimit(ds, free.id)).resolves.toBeUndefined();
    await expect(assertNumberLimit(ds, def.id)).resolves.toBeUndefined();
  });

  it('accepts only the known plans', async () => {
    const err = async (dto: object, cls: new () => object) =>
      (await validate(plainToInstance(cls, dto))).map(e => e.property);
    expect(await err({ name: 'A', plan: 'free forever' }, CreateBusinessDto)).toContain('plan');
    expect(await err({ plan: 'nonsense' }, UpdateBusinessDto)).toContain('plan');
    expect(await err({ name: 'A', plan: 'growth' }, CreateBusinessDto)).toEqual([]);
  });
});
