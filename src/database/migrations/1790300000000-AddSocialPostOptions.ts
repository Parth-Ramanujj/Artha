import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';

/** Per-post YouTube upload options (tags, privacy, playlist, thumbnail, series part) as JSON. */
export class AddSocialPostOptions1790300000000 implements MigrationInterface {
  name = 'AddSocialPostOptions1790300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('social_posts', 'options')) return;
    await queryRunner.addColumn('social_posts', new TableColumn({ name: 'options', type: 'text', isNullable: true }));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('social_posts', 'options');
  }
}
