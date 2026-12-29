import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Web Scraping > Profiles: one saved profile per business, and the links each one is known by. */
export class AddScrapeProfiles1793900000000 implements MigrationInterface {
  name = 'AddScrapeProfiles1793900000000';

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
    if (!(await queryRunner.hasTable('scrape_profiles'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'scrape_profiles',
          columns: [
            id,
            businessId,
            { name: 'name', type: 'varchar', length: '200', default: "''" },
            { name: 'search', type: 'text', default: "''" },
            { name: 'data', type: 'text' },
            { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
            { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex('scrape_profiles', new TableIndex({ columnNames: ['businessId', 'updatedAt'] }));
    }
    if (!(await queryRunner.hasTable('scrape_profile_keys'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'scrape_profile_keys',
          columns: [
            id,
            businessId,
            { name: 'linkKey', type: 'varchar', length: '300' },
            { name: 'profileId', type: 'varchar', length: '36' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'scrape_profile_keys',
        new TableIndex({ columnNames: ['businessId', 'linkKey'], isUnique: true }),
      );
      await queryRunner.createIndex('scrape_profile_keys', new TableIndex({ columnNames: ['profileId'] }));
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('scrape_profile_keys', true);
    await queryRunner.dropTable('scrape_profiles', true);
  }
}
