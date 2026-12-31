import { MigrationInterface, QueryRunner, TableColumn, TableColumnOptions, TableIndex } from 'typeorm';
import { portableColumn } from '../portable-table';

/**
 * Approval before publishing: per-post approval state and client link, story placement and alt text, and a
 * per-account "require approval" switch (on). Posts that exist already keep approval 'not_needed', so
 * anything scheduled before this keeps publishing as it was.
 */
export class AddSocialPostApproval1791600000000 implements MigrationInterface {
  name = 'AddSocialPostApproval1791600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const add = async (table: string, column: TableColumnOptions) => {
      if (!(await queryRunner.hasColumn(table, column.name)))
        await queryRunner.addColumn(table, new TableColumn(portableColumn(queryRunner, column)));
    };
    await add('social_accounts', { name: 'requireApproval', type: 'boolean', default: true });
    await add('social_posts', { name: 'placement', type: 'varchar', length: '10', default: "'feed'" });
    await add('social_posts', { name: 'altText', type: 'text', isNullable: true });
    await add('social_posts', { name: 'approval', type: 'varchar', length: '20', default: "'not_needed'" });
    await add('social_posts', { name: 'approvalNote', type: 'text', isNullable: true });
    await add('social_posts', { name: 'approvedBy', type: 'varchar', length: '150', isNullable: true });
    await add('social_posts', { name: 'approvedAt', type: 'datetime', isNullable: true });
    await add('social_posts', { name: 'approvalTokenHash', type: 'varchar', length: '64', isNullable: true });
    await add('social_posts', { name: 'approvalTokenExpiresAt', type: 'datetime', isNullable: true });
    const table = await queryRunner.getTable('social_posts');
    if (!table?.indices.some(i => i.columnNames.join() === 'approvalTokenHash'))
      await queryRunner.createIndex('social_posts', new TableIndex({ columnNames: ['approvalTokenHash'] }));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const c of [
      'approvalTokenExpiresAt',
      'approvalTokenHash',
      'approvedAt',
      'approvedBy',
      'approvalNote',
      'approval',
      'altText',
      'placement',
    ])
      if (await queryRunner.hasColumn('social_posts', c)) await queryRunner.dropColumn('social_posts', c);
    await queryRunner.dropColumn('social_accounts', 'requireApproval');
  }
}
