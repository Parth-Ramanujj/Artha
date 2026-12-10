import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Instagram analytics: daily follower counts and account insights, and the latest insights per post. */
export class AddSocialAnalytics1791300000000 implements MigrationInterface {
  name = 'AddSocialAnalytics1791300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const id = {
      name: 'id',
      type: 'varchar',
      length: '36',
      isPrimary: true,
      isGenerated: true,
      generationStrategy: 'uuid' as const,
    };
    if (!(await queryRunner.hasTable('social_account_stats'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'social_account_stats',
          columns: [
            id,
            { name: 'businessId', type: 'varchar', length: '36' },
            { name: 'accountId', type: 'varchar', length: '36' },
            { name: 'date', type: 'varchar', length: '10' },
            { name: 'followersCount', type: 'integer', isNullable: true },
            { name: 'mediaCount', type: 'integer', isNullable: true },
            { name: 'metrics', type: 'text', default: "'{}'" },
            { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'social_account_stats',
        new TableIndex({ columnNames: ['accountId', 'date'], isUnique: true }),
      );
    }
    if (!(await queryRunner.hasTable('social_media_insights'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'social_media_insights',
          columns: [
            id,
            { name: 'businessId', type: 'varchar', length: '36' },
            { name: 'accountId', type: 'varchar', length: '36' },
            { name: 'mediaId', type: 'varchar', length: '100' },
            { name: 'productType', type: 'varchar', length: '20' },
            { name: 'mediaType', type: 'varchar', length: '30', isNullable: true },
            { name: 'caption', type: 'text', isNullable: true },
            { name: 'permalink', type: 'text', isNullable: true },
            { name: 'postedAt', type: 'datetime' },
            { name: 'metrics', type: 'text', default: "'{}'" },
            { name: 'insightsError', type: 'text', isNullable: true },
            { name: 'fetchedAt', type: 'datetime', isNullable: true },
            { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
            { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'social_media_insights',
        new TableIndex({ columnNames: ['mediaId'], isUnique: true }),
      );
      await queryRunner.createIndex(
        'social_media_insights',
        new TableIndex({ columnNames: ['accountId', 'postedAt'] }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('social_media_insights', true);
    await queryRunner.dropTable('social_account_stats', true);
  }
}
