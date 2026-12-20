import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Running SLA tickets, and the number and ticket of each SLA event. */
export class AddSlaTickets1793400000000 implements MigrationInterface {
  name = 'AddSlaTickets1793400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('sla_tickets'))) {
      const id = { type: 'varchar', length: '36' } as const;
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'sla_tickets',
          columns: [
            { name: 'id', ...id, isPrimary: true, generationStrategy: 'uuid' },
            { name: 'businessId', ...id },
            { name: 'sessionId', ...id },
            { name: 'conversationId', ...id },
            { name: 'openKey', ...id, isNullable: true },
            { name: 'policyId', ...id },
            { name: 'policyName', type: 'varchar', length: '100' },
            { name: 'firstResponseMinutes', type: 'integer' },
            { name: 'resolutionMinutes', type: 'integer' },
            { name: 'startedAt', type: 'datetime' },
            { name: 'firstResponseDueAt', type: 'datetime' },
            { name: 'resolutionDueAt', type: 'datetime' },
            { name: 'firstRespondedAt', type: 'datetime', isNullable: true },
            { name: 'resolvedAt', type: 'datetime', isNullable: true },
            { name: 'firstResponseBreachedAt', type: 'datetime', isNullable: true },
            { name: 'resolutionBreachedAt', type: 'datetime', isNullable: true },
            { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          ],
        }),
        true,
      );
      await queryRunner.createIndex('sla_tickets', new TableIndex({ columnNames: ['businessId'] }));
      await queryRunner.createIndex(
        'sla_tickets',
        new TableIndex({ name: 'UQ_sla_tickets_openKey', columnNames: ['openKey'], isUnique: true }),
      );
    }
    for (const name of ['sessionId', 'ticketId']) {
      if (!(await queryRunner.hasColumn('sla_events', name))) {
        await queryRunner.addColumn(
          'sla_events',
          new TableColumn({ name, type: 'varchar', length: '36', isNullable: true }),
        );
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropColumn('sla_events', 'ticketId');
    await queryRunner.dropColumn('sla_events', 'sessionId');
    await queryRunner.dropTable('sla_tickets', true);
  }
}
