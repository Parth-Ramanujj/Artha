import { BadRequestException, ConflictException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource } from 'typeorm';
import { Business } from './entities/business.entity';
import { BusinessService } from './business.service';
import { assertBackupShape } from '../infra/data-backup';
import { CredentialsImportService } from '../auth/credentials-import.service';
import type { CredentialsExportResult } from '../auth/credentials-export.service';
import { SaveConfigDto } from '../infra/dto/save-config.dto';
import { CreateApiKeyDto, UpdateApiKeyDto } from '../auth/dto/api-key.dto';

// API-02: wrong input on the Administration routes gave 500 or was saved as is. Each must be a 400 or 409.
describe('Administration input checks', () => {
  it('refuses renaming a business to a name another business has', async () => {
    const ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business],
      synchronize: true,
    });
    await ds.initialize();
    const svc = new BusinessService(ds.getRepository(Business), {} as never, {} as never, {} as never);
    await svc.create({ name: 'Taken' });
    const other = await svc.create({ name: 'Other' });
    await expect(svc.update(other.id, { name: 'Taken' })).rejects.toThrow(ConflictException);
    await expect(svc.update(other.id, { name: 'Other' })).resolves.toBeDefined(); // its own name is fine
    await ds.destroy();
  });

  it.each([
    ['no tables', {}],
    ['tables null', { tables: null }],
    ['tables a list', { tables: [] }],
    ['rows not a list', { tables: { sessions: {} } }],
    ['a row that is not an object', { tables: { sessions: [null] } }],
  ])('refuses a backup with %s', (_label, body) => {
    expect(() => assertBackupShape(body)).toThrow(BadRequestException);
  });

  it('accepts a backup with lists of rows', () => {
    expect(() => assertBackupShape({ tables: { sessions: [{ id: 's' }], webhooks: undefined } })).not.toThrow();
  });

  it.each([
    ['social accounts not a list', { socialAccounts: 'x' }],
    ['an integration that is null', { integrations: [null] }],
    ['AI settings not an object', { aiAndCalling: 'x' }],
  ])('refuses a credentials file with %s', async (_label, extra) => {
    const svc = new CredentialsImportService({ getRepository: () => ({}) } as never);
    const file = { exportedAt: 'now', summary: {}, ...extra } as unknown as CredentialsExportResult;
    await expect(svc.importAll(file)).rejects.toThrow(BadRequestException);
  });

  const configErrors = async (body: unknown) =>
    (await validate(plainToInstance(SaveConfigDto, body))).flatMap(e => e.children ?? []).map(c => c.property);

  it.each([
    ['a port that is not a number', { database: { type: 'postgres', port: 'abc' } }, 'port'],
    ['a pool size below 1', { database: { type: 'postgres', poolSize: -5 } }, 'poolSize'],
    ['a session folder in /etc', { engine: { type: 'baileys', sessionDataPath: '/etc' } }, 'sessionDataPath'],
    ['a media folder that climbs out', { storage: { type: 'local', localPath: '../../root' } }, 'localPath'],
  ])('refuses settings with %s', async (_label, body, field) => {
    expect(await configErrors(body)).toContain(field);
  });

  it('accepts normal settings, and an empty port', async () => {
    expect(
      await configErrors({
        database: { type: 'postgres', port: '5432', poolSize: 10 },
        redis: { enabled: false, port: '' },
        engine: { type: 'baileys', sessionDataPath: './data/sessions' },
        storage: { type: 'local', localPath: '/var/data/media' },
      }),
    ).toEqual([]);
  });

  it('refuses a key name of only spaces', async () => {
    const errs = await validate(plainToInstance(CreateApiKeyDto, { name: '     ' }));
    expect(errs.map(e => e.property)).toContain('name');
    const upd = await validate(plainToInstance(UpdateApiKeyDto, { name: '   ' }));
    expect(upd.map(e => e.property)).toContain('name');
  });
});
