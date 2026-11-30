import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AiWorkforceController } from './ai-workforce.controller';
import { WorkforceCatalogDto } from './ai-workforce.dto';
import type { AiWorkforceSetting } from './ai-workforce-setting.entity';
import type { Repository } from 'typeorm';

const valid = {
  setupFee: 1999,
  agents: [{ id: 'sales', monthlyPrice: 2999, includes: 'Up to 1,000 leads' }],
  plans: [{ label: 'Monthly', days: 30, discountPct: 0 }],
};

const errorsOf = async (body: unknown) =>
  (await validate(plainToInstance(WorkforceCatalogDto, body), { whitelist: true, forbidNonWhitelisted: true })).length;

describe('AiWorkforceController', () => {
  it('saves the price list and reads it back', async () => {
    const rows = new Map<string, AiWorkforceSetting>();
    const repo = {
      findOne: ({ where }: { where: { key: string } }) => Promise.resolve(rows.get(where.key) ?? null),
      save: (row: AiWorkforceSetting) => Promise.resolve(rows.set(row.key, row).get(row.key)),
    } as unknown as Repository<AiWorkforceSetting>;
    const controller = new AiWorkforceController(repo);

    expect(await controller.getCatalog()).toEqual({ catalog: null });
    await controller.saveCatalog(valid as WorkforceCatalogDto);
    expect(await controller.getCatalog()).toEqual({ catalog: valid });
  });

  it('accepts a valid price list', async () => {
    expect(await errorsOf(valid)).toBe(0);
  });

  it.each([
    ['negative price', { ...valid, agents: [{ id: 'sales', monthlyPrice: -1 }] }],
    ['zero-day plan', { ...valid, plans: [{ label: 'X', days: 0, discountPct: 0 }] }],
    ['discount over 90%', { ...valid, plans: [{ label: 'X', days: 30, discountPct: 95 }] }],
    ['no plans', { ...valid, plans: [] }],
    ['bad agent id', { ...valid, agents: [{ id: '<script>', monthlyPrice: 1 }] }],
    ['cost field smuggled in', { ...valid, agents: [{ id: 'sales', monthlyPrice: 1, estMonthlyCost: 5 }] }],
  ])('rejects %s', async (_name, body) => {
    expect(await errorsOf(body)).toBeGreaterThan(0);
  });
});
