import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** One row per counted AI reply or live post, kept so deletes cannot give usage back. */
export class AddWorkforceUsage1793200000000 implements MigrationInterface {
  name = 'AddWorkforceUsage1793200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('workforce_usage')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'workforce_usage',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true },
          { name: 'businessId', type: 'varchar', length: '36' },
          { name: 'metric', type: 'varchar', length: '20' },
          { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await queryRunner.createIndex(
      'workforce_usage',
      new TableIndex({
        name: 'IDX_workforce_usage_business_metric_created',
        columnNames: ['businessId', 'metric', 'createdAt'],
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('workforce_usage', true);
  }
}
