import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';
import { portableColumn, portableTable } from '../portable-table';

/** Per-account brand profile for the AI content tools, and monthly content calendars. */
export class AddSocialContentPlans1791500000000 implements MigrationInterface {
  name = 'AddSocialContentPlans1791500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('social_accounts', 'contentProfile'))) {
      await queryRunner.addColumn(
        'social_accounts',
        new TableColumn(portableColumn(queryRunner, { name: 'contentProfile', type: 'text', default: "'{}'" })),
      );
    }
    if (await queryRunner.hasTable('social_content_plans')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'social_content_plans',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true, isGenerated: true, generationStrategy: 'uuid' },
          { name: 'businessId', type: 'varchar', length: '36' },
          { name: 'accountId', type: 'varchar', length: '36' },
          { name: 'month', type: 'varchar', length: '7' },
          { name: 'items', type: 'text' },
          { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await queryRunner.createIndex(
      'social_content_plans',
      new TableIndex({ columnNames: ['accountId', 'month'], isUnique: true }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('social_content_plans', true);
    await queryRunner.dropColumn('social_accounts', 'contentProfile');
  }
}
