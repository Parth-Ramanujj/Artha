import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { portableColumn } from '../portable-table';

/** Comment agent: per-account agent settings (knowledge base, reply mode) and each comment's category. */
export class AddSocialCommentAgent1791800000000 implements MigrationInterface {
  name = 'AddSocialCommentAgent1791800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('social_accounts', 'agentSettings')))
      await queryRunner.addColumn(
        'social_accounts',
        new TableColumn(portableColumn(queryRunner, { name: 'agentSettings', type: 'text', default: "'{}'" })),
      );
    if (!(await queryRunner.hasColumn('social_comment_logs', 'accountId')))
      await queryRunner.addColumn(
        'social_comment_logs',
        new TableColumn(
          portableColumn(queryRunner, { name: 'accountId', type: 'varchar', length: '36', isNullable: true }),
        ),
      );
    if (!(await queryRunner.hasColumn('social_comment_logs', 'category')))
      await queryRunner.addColumn(
        'social_comment_logs',
        new TableColumn(
          portableColumn(queryRunner, { name: 'category', type: 'varchar', length: '20', isNullable: true }),
        ),
      );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('social_comment_logs', 'category');
    await queryRunner.dropColumn('social_comment_logs', 'accountId');
    await queryRunner.dropColumn('social_accounts', 'agentSettings');
  }
}
