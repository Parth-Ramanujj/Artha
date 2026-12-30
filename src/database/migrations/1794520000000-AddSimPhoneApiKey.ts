import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** The API key a phone was paired with, so a key that is switched off logs its phones out. */
export class AddSimPhoneApiKey1794520000000 implements MigrationInterface {
  name = 'AddSimPhoneApiKey1794520000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('sim_phones', 'apiKeyId'))) {
      await queryRunner.addColumn(
        'sim_phones',
        new TableColumn({ name: 'apiKeyId', type: 'varchar', length: '36', isNullable: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('sim_phones', 'apiKeyId')) await queryRunner.dropColumn('sim_phones', 'apiKeyId');
  }
}
