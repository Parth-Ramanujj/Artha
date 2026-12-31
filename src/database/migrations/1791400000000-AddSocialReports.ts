import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';
import { portableColumn, portableTable } from '../portable-table';

/** Weekly/monthly Instagram reports, and per-account report settings (language, recipients). */
export class AddSocialReports1791400000000 implements MigrationInterface {
  name = 'AddSocialReports1791400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('social_accounts', 'reportSettings'))) {
      await queryRunner.addColumn(
        'social_accounts',
        new TableColumn(portableColumn(queryRunner, { name: 'reportSettings', type: 'text', default: "'{}'" })),
      );
    }
    if (await queryRunner.hasTable('social_reports')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'social_reports',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true, isGenerated: true, generationStrategy: 'uuid' },
          { name: 'businessId', type: 'varchar', length: '36' },
          { name: 'accountId', type: 'varchar', length: '36' },
          { name: 'period', type: 'varchar', length: '10' },
          { name: 'start', type: 'varchar', length: '10' },
          { name: 'end', type: 'varchar', length: '10' },
          { name: 'language', type: 'varchar', length: '5' },
          { name: 'data', type: 'text' },
          { name: 'narrative', type: 'text' },
          { name: 'narrativeSource', type: 'varchar', length: '10' },
          { name: 'html', type: 'text' },
          { name: 'sentTo', type: 'text', isNullable: true },
          { name: 'sendError', type: 'text', isNullable: true },
          { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await queryRunner.createIndex(
      'social_reports',
      new TableIndex({ columnNames: ['accountId', 'period', 'start'], isUnique: true }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('social_reports', true);
    await queryRunner.dropColumn('social_accounts', 'reportSettings');
  }
}
