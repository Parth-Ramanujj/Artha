import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Which phone company placed an AI call, so its status, hang-up and checks go to that company. */
export class AddAiCallTelephonyProvider1791100000000 implements MigrationInterface {
  name = 'AddAiCallTelephonyProvider1791100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('ai_calls', 'telephonyProvider'))) {
      await queryRunner.addColumn(
        'ai_calls',
        new TableColumn({ name: 'telephonyProvider', type: 'varchar', length: '16', isNullable: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('ai_calls', 'telephonyProvider');
  }
}
