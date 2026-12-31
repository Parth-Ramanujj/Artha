import { DataSource } from 'typeorm';
import { AddAiCallingBusinessSettings1793800000000 } from '../1793800000000-AddAiCallingBusinessSettings';
import { AiCallingBusinessSetting } from '../../../modules/ai-calling/entities/ai-calling-business-setting.entity';

describe('AddAiCallingBusinessSettings migration', () => {
  it('creates a table the entity reads and writes, one row per business and key, and reverts', async () => {
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [AiCallingBusinessSetting] });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    const migration = new AddAiCallingBusinessSettings1793800000000();
    await migration.up(qr);
    await migration.up(qr); // idempotent

    const repo = ds.getRepository(AiCallingBusinessSetting);
    await repo.insert({ businessId: 'b1', key: 'secret.SARVAM_API_KEY', value: 'enc' });
    await repo.insert({ businessId: 'b2', key: 'secret.SARVAM_API_KEY', value: 'enc2' });
    await expect(repo.insert({ businessId: 'b1', key: 'secret.SARVAM_API_KEY', value: 'x' })).rejects.toThrow(/UNIQUE/);
    expect(await repo.count({ where: { businessId: 'b1' } })).toBe(1);

    await migration.down(qr);
    expect(await qr.hasTable('ai_calling_business_settings')).toBe(false);
    await ds.destroy();
  });
});
