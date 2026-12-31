import { MigrationInterface, QueryRunner, TableColumnOptions, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

const uuid = (name: string, isNullable = false): TableColumnOptions => ({
  name,
  type: 'varchar',
  length: '36',
  isNullable,
});
const text = (name: string, length: number, isNullable = false): TableColumnOptions => ({
  name,
  type: 'varchar',
  length: String(length),
  isNullable,
});
const date = (name: string, isNullable = true): TableColumnOptions => ({ name, type: 'datetime', isNullable });
const now = (name: string): TableColumnOptions => ({ name, type: 'datetime', default: 'CURRENT_TIMESTAMP' });
const id: TableColumnOptions = { ...uuid('id'), isPrimary: true, generationStrategy: 'uuid' };

/** Android phones paired with a business, and the calls and SMS made with their SIMs. */
export class AddSimPhone1794500000000 implements MigrationInterface {
  name = 'AddSimPhone1794500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('sim_phones'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'sim_phones',
          columns: [
            id,
            uuid('businessId'),
            text('name', 60),
            text('model', 80, true),
            text('androidVersion', 20, true),
            text('appVersion', 20, true),
            { name: 'sims', type: 'text' },
            text('tokenHash', 64),
            date('lastSeenAt'),
            now('createdAt'),
          ],
        }),
        true,
      );
      await queryRunner.createIndex('sim_phones', new TableIndex({ columnNames: ['businessId'] }));
      await queryRunner.createIndex(
        'sim_phones',
        new TableIndex({ name: 'UQ_sim_phones_token', columnNames: ['tokenHash'], isUnique: true }),
      );
    }

    if (!(await queryRunner.hasTable('sim_calls'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'sim_calls',
          columns: [
            id,
            uuid('businessId'),
            uuid('phoneId'),
            text('deviceCallId', 64, true),
            text('direction', 3),
            text('number', 20),
            text('contactName', 200, true),
            { name: 'simSlot', type: 'integer', isNullable: true },
            text('status', 10),
            text('outcome', 10, true),
            text('error', 200, true),
            date('startedAt', false),
            date('answeredAt'),
            date('endedAt'),
            { name: 'durationSeconds', type: 'integer', default: 0 },
            uuid('requestedBy', true),
            now('createdAt'),
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'sim_calls',
        new TableIndex({ name: 'IDX_sim_calls_business_created', columnNames: ['businessId', 'createdAt'] }),
      );
      await queryRunner.createIndex(
        'sim_calls',
        new TableIndex({ name: 'UQ_sim_calls_device', columnNames: ['phoneId', 'deviceCallId'], isUnique: true }),
      );
    }

    if (!(await queryRunner.hasTable('sim_messages'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'sim_messages',
          columns: [
            id,
            uuid('businessId'),
            uuid('phoneId'),
            text('number', 20),
            text('contactName', 200, true),
            { name: 'body', type: 'text' },
            { name: 'simSlot', type: 'integer', isNullable: true },
            text('status', 10),
            text('error', 200, true),
            uuid('requestedBy', true),
            now('createdAt'),
            now('updatedAt'),
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'sim_messages',
        new TableIndex({ name: 'IDX_sim_messages_business_created', columnNames: ['businessId', 'createdAt'] }),
      );
      await queryRunner.createIndex(
        'sim_messages',
        new TableIndex({ name: 'IDX_sim_messages_phone_created', columnNames: ['phoneId', 'createdAt'] }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('sim_messages', true);
    await queryRunner.dropTable('sim_calls', true);
    await queryRunner.dropTable('sim_phones', true);
  }
}
