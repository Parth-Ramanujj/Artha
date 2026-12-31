import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Scraping section: runs, the pages they read, and selector fingerprints for adaptive selectors. */
export class AddScraper1791700000000 implements MigrationInterface {
  name = 'AddScraper1791700000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const id = {
      name: 'id',
      type: 'varchar',
      length: '36',
      isPrimary: true,
      isGenerated: true,
      generationStrategy: 'uuid' as const,
    };
    const businessId = { name: 'businessId', type: 'varchar', length: '36' };
    if (!(await queryRunner.hasTable('scrape_jobs'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'scrape_jobs',
          columns: [
            id,
            businessId,
            { name: 'kind', type: 'varchar', length: '10' },
            { name: 'target', type: 'varchar', length: '500' },
            { name: 'input', type: 'text' },
            { name: 'status', type: 'varchar', length: '12', default: "'running'" },
            { name: 'progress', type: 'varchar', length: '300', default: "''" },
            { name: 'found', type: 'integer', default: 0 },
            { name: 'done', type: 'integer', default: 0 },
            { name: 'failed', type: 'integer', default: 0 },
            { name: 'result', type: 'text', isNullable: true },
            { name: 'error', type: 'varchar', length: '500', isNullable: true },
            { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
            { name: 'finishedAt', type: 'datetime', isNullable: true },
          ],
        }),
        true,
      );
      await queryRunner.createIndex('scrape_jobs', new TableIndex({ columnNames: ['businessId', 'createdAt'] }));
    }
    if (!(await queryRunner.hasTable('scrape_pages'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'scrape_pages',
          columns: [
            id,
            { name: 'jobId', type: 'varchar', length: '36' },
            businessId,
            { name: 'url', type: 'varchar', length: '2000' },
            { name: 'status', type: 'integer', default: 0 },
            { name: 'engine', type: 'varchar', length: '10', default: "''" },
            { name: 'title', type: 'varchar', length: '500', default: "''" },
            { name: 'markdown', type: 'text', default: "''" },
            { name: 'data', type: 'text' },
            { name: 'error', type: 'varchar', length: '500', isNullable: true },
            { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex('scrape_pages', new TableIndex({ columnNames: ['jobId'] }));
    }
    if (!(await queryRunner.hasTable('scrape_fingerprints'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'scrape_fingerprints',
          columns: [
            id,
            businessId,
            { name: 'host', type: 'varchar', length: '255' },
            { name: 'selector', type: 'varchar', length: '300' },
            { name: 'fingerprint', type: 'text' },
            { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'scrape_fingerprints',
        new TableIndex({ columnNames: ['businessId', 'host', 'selector'], isUnique: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('scrape_fingerprints', true);
    await queryRunner.dropTable('scrape_pages', true);
    await queryRunner.dropTable('scrape_jobs', true);
  }
}
