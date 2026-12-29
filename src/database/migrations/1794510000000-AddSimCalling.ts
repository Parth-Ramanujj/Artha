import { MigrationInterface, QueryRunner, TableColumn, TableColumnOptions } from 'typeorm';

const COLUMNS: Array<[table: string, column: TableColumnOptions]> = [
  ['voice_agents', { name: 'simPhoneId', type: 'varchar', length: '36', isNullable: true }],
  ['voice_agents', { name: 'simSlot', type: 'integer', isNullable: true }],
  ['voice_agents', { name: 'recording', type: 'text', isNullable: true }],
  ['voice_agents', { name: 'recordingName', type: 'varchar', length: '120', isNullable: true }],
  ['voice_agents', { name: 'recordingSeconds', type: 'integer', isNullable: true }],
  ['ai_calls', { name: 'heardSeconds', type: 'integer', isNullable: true }],
  ['sim_calls', { name: 'automatic', type: 'boolean', default: false }],
  ['sim_calls', { name: 'reply', type: 'varchar', length: '20', isNullable: true }],
  ['sim_calls', { name: 'note', type: 'varchar', length: '1000', isNullable: true }],
  ['sim_calls', { name: 'leadId', type: 'varchar', length: '36', isNullable: true }],
];

/** Calling agents that call from a paired phone's SIM and may play a recorded voice. */
export class AddSimCalling1794510000000 implements MigrationInterface {
  name = 'AddSimCalling1794510000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of COLUMNS) {
      if (!(await queryRunner.hasColumn(table, column.name))) {
        await queryRunner.addColumn(table, new TableColumn(column));
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of [...COLUMNS].reverse()) {
      if (await queryRunner.hasColumn(table, column.name)) await queryRunner.dropColumn(table, column.name);
    }
  }
}
