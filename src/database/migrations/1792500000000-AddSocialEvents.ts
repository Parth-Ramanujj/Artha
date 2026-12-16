import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Comments and DMs a platform delivered, kept until they are handled, so a restart loses none. */
export class AddSocialEvents1792500000000 implements MigrationInterface {
  name = 'AddSocialEvents1792500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('social_events')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'social_events',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true, isGenerated: true, generationStrategy: 'uuid' },
          { name: 'kind', type: 'varchar', length: '10' },
          { name: 'payload', type: 'text' },
          { name: 'attempts', type: 'integer', default: 0 },
          { name: 'nextTryAt', type: 'datetime' },
          { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await queryRunner.createIndex('social_events', new TableIndex({ columnNames: ['nextTryAt'] }));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('social_events', true);
  }
}
