import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { portableColumn } from '../portable-table';

/** Per-account safety rails for the Instagram/Facebook agent: dry-run, pause and daily caps. */
export class AddSocialAccountSafety1791200000000 implements MigrationInterface {
  name = 'AddSocialAccountSafety1791200000000';

  private readonly columns = [
    { name: 'dryRun', type: 'boolean', default: false },
    { name: 'paused', type: 'boolean', default: false },
    { name: 'dailyReplyCap', type: 'integer', default: 200 },
    { name: 'dailyDmCap', type: 'integer', default: 200 },
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const column of this.columns) {
      if (await queryRunner.hasColumn('social_accounts', column.name)) continue;
      await queryRunner.addColumn('social_accounts', new TableColumn(portableColumn(queryRunner, column)));
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const column of this.columns) await queryRunner.dropColumn('social_accounts', column.name);
  }
}
