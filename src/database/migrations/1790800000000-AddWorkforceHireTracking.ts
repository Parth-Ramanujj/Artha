import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';

/**
 * Safe retries and tracking for AI agent hires: the caller's requestId (one hire per id per partner),
 * how it was sold, its plan limits, and indexes for "one active hire per customer and agent" checks and
 * "changed since" syncs.
 */
export class AddWorkforceHireTracking1790800000000 implements MigrationInterface {
  name = 'AddWorkforceHireTracking1790800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('workforce_hires', 'requestId'))) {
      await queryRunner.addColumns('workforce_hires', [
        new TableColumn({ name: 'requestId', type: 'varchar', length: '100', isNullable: true }),
        new TableColumn({ name: 'source', type: 'varchar', length: '20', default: "'direct'" }),
        new TableColumn({ name: 'limits', type: 'text', isNullable: true }),
      ]);
    }
    await queryRunner.createIndex(
      'workforce_hires',
      new TableIndex({
        name: 'UQ_workforce_hires_partner_request',
        columnNames: ['partnerId', 'requestId'],
        isUnique: true,
      }),
    );
    await queryRunner.createIndex(
      'workforce_hires',
      new TableIndex({ name: 'IDX_workforce_hires_customer_agent', columnNames: ['customerBusinessId', 'agentId'] }),
    );
    await queryRunner.createIndex(
      'workforce_hires',
      new TableIndex({ name: 'IDX_workforce_hires_updated', columnNames: ['updatedAt'] }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropIndex('workforce_hires', 'IDX_workforce_hires_updated');
    await queryRunner.dropIndex('workforce_hires', 'IDX_workforce_hires_customer_agent');
    await queryRunner.dropIndex('workforce_hires', 'UQ_workforce_hires_partner_request');
    await queryRunner.dropColumns('workforce_hires', ['limits', 'source', 'requestId']);
  }
}
