import { MigrationInterface, QueryRunner } from 'typeorm';
import { portableTable } from '../portable-table';

/** Each business's own AI calling keys and engine choices; the platform rows stay in ai_calling_settings. */
export class AddAiCallingBusinessSettings1793800000000 implements MigrationInterface {
  name = 'AddAiCallingBusinessSettings1793800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('ai_calling_business_settings')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'ai_calling_business_settings',
        columns: [
          { name: 'businessId', type: 'varchar', length: '36', isPrimary: true },
          { name: 'key', type: 'varchar', length: '60', isPrimary: true },
          { name: 'value', type: 'text' },
          { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('ai_calling_business_settings', true);
  }
}
