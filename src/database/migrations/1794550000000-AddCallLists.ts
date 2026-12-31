import { MigrationInterface, QueryRunner, TableColumnOptions, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

const text = (name: string, length: number, isNullable = true): TableColumnOptions => ({
  name,
  type: 'varchar',
  length: String(length),
  isNullable,
});
const now = (name: string): TableColumnOptions => ({ name, type: 'datetime', default: 'CURRENT_TIMESTAMP' });
const id: TableColumnOptions = { ...text('id', 36, false), isPrimary: true, generationStrategy: 'uuid' };

/** Call lists (plan 029): people to call, uploaded with their business, and what came of each call. */
export class AddCallLists1794550000000 implements MigrationInterface {
  name = 'AddCallLists1794550000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('call_lists'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'call_lists',
          columns: [
            id,
            text('businessId', 36, false),
            text('name', 150, false),
            { ...text('source', 10, false), default: "'dashboard'" },
            now('createdAt'),
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'call_lists',
        new TableIndex({ name: 'IDX_call_lists_business', columnNames: ['businessId'] }),
      );
    }
    if (!(await queryRunner.hasTable('call_list_contacts'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'call_list_contacts',
          columns: [
            id,
            text('businessId', 36, false),
            text('listId', 36, false),
            text('phone', 20, false),
            text('name', 120),
            text('company', 120),
            text('about', 500),
            { ...text('status', 16, false), default: "'new'" },
            { name: 'score', type: 'integer', isNullable: true },
            text('temperature', 10),
            { name: 'lastSummary', type: 'text', isNullable: true },
            { name: 'nextStep', type: 'text', isNullable: true },
            { name: 'notes', type: 'text', isNullable: true },
            { name: 'calls', type: 'integer', default: 0 },
            { name: 'lastCallAt', type: 'datetime', isNullable: true },
            text('batchId', 36),
            text('leadId', 36),
            now('createdAt'),
            now('updatedAt'),
          ],
        }),
        true,
      );
      const index = (name: string, columnNames: string[], isUnique = false) =>
        queryRunner.createIndex('call_list_contacts', new TableIndex({ name, columnNames, isUnique }));
      await index('UQ_call_list_contacts_number', ['listId', 'phone'], true);
      await index('IDX_call_list_contacts_business_phone', ['businessId', 'phone']);
      await index('IDX_call_list_contacts_list_status', ['listId', 'status']);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('call_list_contacts', true);
    await queryRunner.dropTable('call_lists', true);
  }
}
