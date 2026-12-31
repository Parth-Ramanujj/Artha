import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/**
 * Lead autopilot: its settings per business (on the sales agent's config row) and the CRM deal it
 * opened for a prospect that turned hot.
 */
export class AddSalesPipeline1790900000000 implements MigrationInterface {
  name = 'AddSalesPipeline1790900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('sales_agent_configs', 'pipeline'))) {
      await queryRunner.addColumn(
        'sales_agent_configs',
        new TableColumn({ name: 'pipeline', type: 'text', isNullable: true }),
      );
    }
    if (!(await queryRunner.hasColumn('sales_agent_prospects', 'dealId'))) {
      await queryRunner.addColumn(
        'sales_agent_prospects',
        new TableColumn({ name: 'dealId', type: 'varchar', length: '36', isNullable: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('sales_agent_prospects', 'dealId');
    await queryRunner.dropColumn('sales_agent_configs', 'pipeline');
  }
}
