import { DataSource } from 'typeorm';
import { AuditLog } from '../../modules/audit/entities/audit-log.entity';
import { inList } from './in-list';

describe('inList when the main database is on Postgres', () => {
  const env = process.env;
  afterEach(() => {
    process.env = env;
  });

  it('sends the ids as one array, without the SQLite-only json_each', async () => {
    process.env = { ...env, DATABASE_TYPE: 'postgres', MAIN_DATABASE_TYPE: 'postgres' };
    const pg = new DataSource({ type: 'postgres', entities: [AuditLog] });
    // Builds the entity metadata without opening a connection.
    await (pg as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
    const [sql, params] = pg
      .getRepository(AuditLog)
      .createQueryBuilder('a')
      .setFindOptions({ where: { apiKeyId: inList(['a', 'b']) } })
      .getQueryAndParameters();
    expect(sql).toContain('"apiKeyId" = ANY($1)');
    expect(sql).not.toContain('json_each');
    expect(params).toEqual([['a', 'b']]);
  });
});
