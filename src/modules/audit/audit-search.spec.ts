import { BadRequestException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';
import { AuditLog, AuditAction, AuditSeverity } from './entities/audit-log.entity';

// FUNC-06: the screen searched only the 20 rows it had loaded, and had no date filter.
describe('Audit log search and dates', () => {
  let ds: DataSource;
  let service: AuditService;

  beforeEach(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [AuditLog], synchronize: true });
    await ds.initialize();
    const repo = ds.getRepository(AuditLog);
    service = new AuditService(repo);
    for (let i = 0; i < 60; i++) {
      await repo.save(
        repo.create({
          action: AuditAction.API_REQUEST,
          severity: AuditSeverity.INFO,
          method: 'PUT',
          path: i === 3 ? '/api/businesses/Needle-Shop' : `/api/sessions/${i}`,
          createdAt: new Date(Date.UTC(2026, 11, 1 + (i % 20))),
        }),
      );
    }
    await repo.save(
      repo.create({
        action: AuditAction.API_REQUEST,
        severity: AuditSeverity.ERROR,
        errorMessage: 'Disk full on NEEDLE',
      }),
    );
  });
  afterEach(() => ds.destroy());

  it('finds rows beyond the first page, in path and error text, ignoring case', async () => {
    const { data, total } = await service.findAll({ search: 'needle', limit: 20 });
    expect(total).toBe(2);
    expect(data.map(r => r.path ?? r.errorMessage).sort()).toEqual([
      '/api/businesses/Needle-Shop',
      'Disk full on NEEDLE',
    ]);
  });

  it('finds a change by the values it recorded (a new business name)', async () => {
    const repo = ds.getRepository(AuditLog);
    await repo.save(
      repo.create({
        action: AuditAction.API_REQUEST,
        severity: AuditSeverity.INFO,
        metadata: { values: { name: 'Acme Renamed' } },
      }),
    );
    expect((await service.findAll({ search: 'acme renamed' })).total).toBe(1);
  });

  it('treats % and _ as plain text', async () => {
    expect((await service.findAll({ search: '%' })).total).toBe(0);
  });

  it('filters by date through the API, and refuses a date it cannot read', async () => {
    const controller = new AuditController(service);
    const owner = { businessId: null, allowedSessions: null } as never;
    const from = '2026-12-02T00:00:00.000Z';
    const to = '2026-12-03T23:59:59.999Z';
    const r = await controller.findAll(
      owner,
      undefined,
      undefined,
      undefined,
      undefined,
      '100',
      undefined,
      undefined,
      from,
      to,
    );
    expect(r.total).toBe(6);
    await expect(
      controller.findAll(owner, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'soon'),
    ).rejects.toThrow(BadRequestException);
  });
});
