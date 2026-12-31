import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Long library posts now run in the background: whether a run is still going, and which chats failed. */
export class AddLibraryRunProgress1792300000000 implements MigrationInterface {
  name = 'AddLibraryRunProgress1792300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('library_runs', 'running'))) {
      await queryRunner.addColumn(
        'library_runs',
        new TableColumn({ name: 'running', type: 'boolean', default: false }),
      );
    }
    if (!(await queryRunner.hasColumn('library_runs', 'failedChatIds'))) {
      await queryRunner.addColumn(
        'library_runs',
        new TableColumn({ name: 'failedChatIds', type: 'text', isNullable: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('library_runs', 'failedChatIds');
    await queryRunner.dropColumn('library_runs', 'running');
  }
}
