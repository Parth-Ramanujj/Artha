import { MigrationInterface, QueryRunner } from 'typeorm';
import { portableTable } from '../portable-table';

/** Key/value store for the AI Workforce price list the super admin edits. */
export class AddAiWorkforceSettings1790600000000 implements MigrationInterface {
  name = 'AddAiWorkforceSettings1790600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'ai_workforce_settings',
        columns: [
          { name: 'key', type: 'varchar', length: '60', isPrimary: true },
          { name: 'value', type: 'text' },
          { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('ai_workforce_settings', true);
  }
}
