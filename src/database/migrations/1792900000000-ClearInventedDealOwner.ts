import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Where a real person's name is saved. Team members have no table of their own: staff are named on chats, in
 * assignment rules and on API keys. The keys are in this database only with MAIN_DATABASE_TYPE=postgres.
 */
const STAFF_NAMES = [
  ['conversations', 'assignedName'],
  ['conversations', 'assignedTo'],
  ['assignment_rules', 'agents'],
  ['api_keys', 'name'],
];

/**
 * The deal form used to fill in an invented owner, 'Amit Shah'. Those deals become 'Unassigned', except in a
 * business where that name is also found on its staff.
 */
export class ClearInventedDealOwner1792900000000 implements MigrationInterface {
  name = 'ClearInventedDealOwner1792900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const keep = new Set<string>();
    for (const [table, column] of STAFF_NAMES) {
      if (!(await queryRunner.hasColumn(table, column))) continue;
      const rows = (await queryRunner.query(
        `SELECT DISTINCT "businessId" FROM "${table}" WHERE LOWER("${column}") LIKE '%amit shah%'`,
      )) as { businessId: string | null }[];
      for (const row of rows) keep.add(row.businessId ?? '');
    }
    // The platform admin's rows are saved under the default business, 'default' or '' (see owners.ts).
    const defaults = (await queryRunner.query(`SELECT "id" FROM "businesses" WHERE "slug" = 'default'`)) as {
      id: string;
    }[];
    const admin = [...defaults.map(b => b.id), 'default', ''];
    if (admin.some(id => keep.has(id))) admin.forEach(id => keep.add(id));

    const update = queryRunner.manager
      .createQueryBuilder()
      .update('deals')
      // updatedAt stays: without this TypeORM sets it to now, and old wins would count as today's.
      .set({ assignedTo: 'Unassigned', updatedAt: () => '"updatedAt"' })
      .where(`"assignedTo" = 'Amit Shah'`);
    if (keep.size) update.andWhere('"businessId" NOT IN (:...keep)', { keep: [...keep] });
    await update.execute();
  }

  public async down(): Promise<void> {
    // Nothing to undo: which deals had the invented name is not recorded, and it was never true.
  }
}
