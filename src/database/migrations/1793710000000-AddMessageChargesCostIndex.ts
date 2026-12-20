import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Covering index for the Message Costs page (PERF-01). Its totals read only these columns of the messages of a
 * business in a period, so with them in the index SQLite and PostgreSQL never visit the table itself. On the
 * default SQLite backend those queries run on the event loop, so every millisecond they save is one the server
 * can answer others. The leading (sessionId, createdAt) also serves every query the older
 * IDX_message_charges_session_created did; that one is kept so this change can be undone on its own.
 *
 * `IF NOT EXISTS` keeps it safe where `synchronize` already made the same-named index declared on the entity.
 * statement_timeout is lifted for this transaction on PostgreSQL, as in AddMessagesCreatedAtIndex: a large table
 * may take longer than the pool's limit to index at boot.
 */
export class AddMessageChargesCostIndex1793710000000 implements MigrationInterface {
  name = 'AddMessageChargesCostIndex1793710000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.dataSource.options.type === 'postgres') {
      await queryRunner.query('SET LOCAL statement_timeout = 0');
    }
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_message_charges_cost" ON "message_charges" ` +
        `("sessionId", "createdAt", "category", "billable", "campaignId", "status", "estimatedInr", "chatId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_message_charges_cost"`);
  }
}
