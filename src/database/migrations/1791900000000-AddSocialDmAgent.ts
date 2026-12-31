import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** DM agent: per-chat state (bot / person / opted out) and the lead details collected in the chat. */
export class AddSocialDmAgent1791900000000 implements MigrationInterface {
  name = 'AddSocialDmAgent1791900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('social_dm_threads')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'social_dm_threads',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true, isGenerated: true, generationStrategy: 'uuid' },
          { name: 'businessId', type: 'varchar', length: '36' },
          { name: 'accountId', type: 'varchar', length: '36' },
          { name: 'threadId', type: 'varchar', length: '100' },
          { name: 'mode', type: 'varchar', length: '10', default: "'bot'" },
          { name: 'reason', type: 'varchar', length: '200', isNullable: true },
          { name: 'leadName', type: 'varchar', length: '150', isNullable: true },
          { name: 'leadPhone', type: 'varchar', length: '20', isNullable: true },
          { name: 'requirement', type: 'text', isNullable: true },
          { name: 'hotAlertedAt', type: 'datetime', isNullable: true },
          { name: 'sheetSavedAt', type: 'datetime', isNullable: true },
          { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await queryRunner.createIndex(
      'social_dm_threads',
      new TableIndex({ columnNames: ['accountId', 'threadId'], isUnique: true }),
    );
    await queryRunner.createIndex('social_dm_threads', new TableIndex({ columnNames: ['businessId', 'mode'] }));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('social_dm_threads', true);
  }
}
