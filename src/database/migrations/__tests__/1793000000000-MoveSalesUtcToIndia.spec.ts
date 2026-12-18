import { DataSource } from 'typeorm';
import { SalesAgentConfig } from '../../../modules/sales-agent/entities/sales-agent.entity';
import { AddSalesAgent1788000000000 } from '../1788000000000-AddSalesAgent';
import { MoveSalesUtcToIndia1793000000000 } from '../1793000000000-MoveSalesUtcToIndia';

describe('MoveSalesUtcToIndia migration', () => {
  it('moves UTC and missing timezones to India, keeps the other keys and every other timezone', async () => {
    // With the entity loaded, as in the app: TypeORM then encodes a simple-json value itself.
    const ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [SalesAgentConfig] });
    await ds.initialize();
    const runner = ds.createQueryRunner();
    await new AddSalesAgent1788000000000().up(runner);
    const rest = { heartbeatMinutes: 20, quietStart: '22:00', quietEnd: '08:00' };
    const before: Record<string, string | undefined> = {
      utc: 'UTC',
      empty: '',
      missing: undefined,
      india: 'Asia/Kolkata',
      dubai: 'Asia/Dubai',
      london: 'Europe/London',
    };
    for (const [id, timezone] of Object.entries(before)) {
      await runner.query(
        `INSERT INTO "sales_agent_configs" ("id", "businessId", "persona", "product", "icp", "whatsapp", "email", "schedule")
         VALUES (?, ?, '{}', '{}', '{}', '{}', '{}', ?)`,
        [id, id, JSON.stringify({ ...rest, timezone })],
      );
    }

    const migration = new MoveSalesUtcToIndia1793000000000();
    await migration.up(runner);
    await migration.up(runner);
    await migration.down();

    const rows = await ds.getRepository(SalesAgentConfig).find({ select: { id: true, schedule: true } });
    expect(Object.fromEntries(rows.map(r => [r.id, r.schedule]))).toEqual({
      utc: { ...rest, timezone: 'Asia/Kolkata' },
      empty: { ...rest, timezone: 'Asia/Kolkata' },
      missing: { ...rest, timezone: 'Asia/Kolkata' },
      india: { ...rest, timezone: 'Asia/Kolkata' },
      dubai: { ...rest, timezone: 'Asia/Dubai' },
      london: { ...rest, timezone: 'Europe/London' },
    });
    await runner.release();
    await ds.destroy();
  });
});
