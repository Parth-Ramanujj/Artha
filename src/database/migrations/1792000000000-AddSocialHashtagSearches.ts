import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Hashtag Search API use per Instagram account, to keep within Meta's 30 hashtags per 7 days. */
export class AddSocialHashtagSearches1792000000000 implements MigrationInterface {
  name = 'AddSocialHashtagSearches1792000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('social_hashtag_searches')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'social_hashtag_searches',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true, isGenerated: true, generationStrategy: 'uuid' },
          { name: 'businessId', type: 'varchar', length: '36' },
          { name: 'accountId', type: 'varchar', length: '36' },
          { name: 'hashtag', type: 'varchar', length: '100' },
          { name: 'hashtagId', type: 'varchar', length: '50', isNullable: true },
          { name: 'firstSearchedAt', type: 'datetime' },
          { name: 'lastSearchedAt', type: 'datetime' },
          { name: 'result', type: 'text', default: "'{}'" },
        ],
      }),
      true,
    );
    await queryRunner.createIndex(
      'social_hashtag_searches',
      new TableIndex({ columnNames: ['accountId', 'hashtag'], isUnique: true }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('social_hashtag_searches', true);
  }
}
