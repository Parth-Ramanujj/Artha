import { MigrationInterface, QueryRunner, TableColumn, TableColumnOptions } from 'typeorm';

/** An AI calling agent can answer the calls that ring on its paired phone (SIM phone, incoming answer). */
const COLUMNS: TableColumnOptions[] = [
  { name: 'incomingMode', type: 'varchar', length: '10', isNullable: false, default: "'off'" },
  { name: 'incomingAfterSeconds', type: 'integer', isNullable: false, default: 20 },
  { name: 'incomingHours', type: 'varchar', length: '10', isNullable: false, default: "'always'" },
  { name: 'incomingGreeting', type: 'text', isNullable: true },
];

export class AddSimIncomingAnswer1794540000000 implements MigrationInterface {
  name = 'AddSimIncomingAnswer1794540000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('voice_agents'))) return;
    for (const column of COLUMNS) {
      if (!(await queryRunner.hasColumn('voice_agents', column.name))) {
        await queryRunner.addColumn('voice_agents', new TableColumn(column));
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('voice_agents'))) return;
    for (const column of [...COLUMNS].reverse()) {
      if (await queryRunner.hasColumn('voice_agents', column.name)) {
        await queryRunner.dropColumn('voice_agents', column.name);
      }
    }
  }
}
