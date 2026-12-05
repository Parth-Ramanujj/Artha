import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Usage caps the super admin sets for AI agents: per partner (per agent) and per single hire. */
export class AddWorkforceAdminLimits1791000000000 implements MigrationInterface {
  name = 'AddWorkforceAdminLimits1791000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('workforce_partners', 'agentLimits'))) {
      await queryRunner.addColumn(
        'workforce_partners',
        new TableColumn({ name: 'agentLimits', type: 'text', isNullable: true }),
      );
    }
    if (!(await queryRunner.hasColumn('workforce_hires', 'adminLimits'))) {
      await queryRunner.addColumn(
        'workforce_hires',
        new TableColumn({ name: 'adminLimits', type: 'text', isNullable: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('workforce_hires', 'adminLimits');
    await queryRunner.dropColumn('workforce_partners', 'agentLimits');
  }
}
