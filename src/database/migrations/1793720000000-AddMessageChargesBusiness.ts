import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';

/**
 * Gives charges without a business the business of their number (the default business for a number without one).
 * Also run at start-up by MessageCostsService, because a database kept by `synchronize` never runs migrations.
 */
export const FILL_CHARGE_BUSINESS_SQL =
  `UPDATE "message_charges" SET "businessId" = (` +
  `SELECT COALESCE(s."businessId", (SELECT b."id" FROM "businesses" b WHERE b."slug" = 'default')) ` +
  `FROM "sessions" s WHERE s."id" = "message_charges"."sessionId") ` +
  `WHERE "businessId" IS NULL`;

const COVER = ['createdAt', 'category', 'billable', 'campaignId', 'status', 'estimatedInr', 'chatId'];

/**
 * DB-01: a message charge remembers its business, so deleting a WhatsApp number no longer wipes that number's
 * spending from Message Costs and the budget. Existing rows get the business of their number (a number without
 * one belongs to the default business, as on the page). Rows of numbers deleted earlier keep NULL: nothing tells
 * which business they had, and they stay as invisible as before.
 *
 * The covering index of 1793710000000 led with sessionId; the totals now filter by businessId, so it is replaced
 * by one that leads with businessId and still carries sessionId for keys limited to some numbers.
 * statement_timeout is lifted on PostgreSQL for the back-fill and the index, as in AddMessagesCreatedAtIndex.
 */
export class AddMessageChargesBusiness1793720000000 implements MigrationInterface {
  name = 'AddMessageChargesBusiness1793720000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.dataSource.options.type === 'postgres') {
      await queryRunner.query('SET LOCAL statement_timeout = 0');
    }
    if (!(await queryRunner.hasColumn('message_charges', 'businessId'))) {
      await queryRunner.addColumn(
        'message_charges',
        new TableColumn({ name: 'businessId', type: 'varchar', length: '36', isNullable: true }),
      );
    }
    await queryRunner.query(FILL_CHARGE_BUSINESS_SQL);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_message_charges_cost"`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_message_charges_business_cost" ON "message_charges" ` +
        `(${['businessId', 'createdAt', 'sessionId', ...COVER.slice(1)].map(c => `"${c}"`).join(', ')})`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_message_charges_business_cost"`);
    if (await queryRunner.hasColumn('message_charges', 'businessId')) {
      await queryRunner.dropColumn('message_charges', 'businessId');
    }
    await queryRunner.createIndex(
      'message_charges',
      new TableIndex({ name: 'IDX_message_charges_cost', columnNames: ['sessionId', ...COVER] }),
    );
  }
}
