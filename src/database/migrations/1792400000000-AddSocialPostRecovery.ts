import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** What is needed to tell, after a crash, whether a post went live, and to try a refused one again. */
export class AddSocialPostRecovery1792400000000 implements MigrationInterface {
  name = 'AddSocialPostRecovery1792400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('social_posts', 'containerId'))) {
      await queryRunner.addColumn(
        'social_posts',
        new TableColumn({ name: 'containerId', type: 'varchar', length: '100', isNullable: true }),
      );
    }
    if (!(await queryRunner.hasColumn('social_posts', 'attempts'))) {
      await queryRunner.addColumn('social_posts', new TableColumn({ name: 'attempts', type: 'integer', default: 0 }));
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('social_posts', 'attempts');
    await queryRunner.dropColumn('social_posts', 'containerId');
  }
}
