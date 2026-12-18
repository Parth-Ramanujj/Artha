import { MigrationInterface, QueryRunner } from 'typeorm';

const OPEN = `"channel" = 'phone' AND "status" IN ('queued', 'dialing', 'ringing', 'in_progress')`;

/**
 * One open phone call per business and number, also when two requests arrive at the same moment. Of duplicates
 * already there, the one furthest along stays (then the oldest); the others are cancelled, not deleted.
 */
export class AddAiCallOpenUnique1792600000000 implements MigrationInterface {
  name = 'AddAiCallOpenUnique1792600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "ai_calls" SET "status" = 'canceled', "error" = 'Cancelled: this number was queued twice'
      WHERE "id" IN (
        SELECT "id" FROM (
          SELECT "id", ROW_NUMBER() OVER (
            PARTITION BY "businessId", "phone"
            ORDER BY CASE "status" WHEN 'in_progress' THEN 0 WHEN 'ringing' THEN 1 WHEN 'dialing' THEN 2 ELSE 3 END,
              "createdAt", "id"
          ) AS "place"
          FROM "ai_calls" WHERE ${OPEN}
        ) AS "ranked" WHERE "place" > 1
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_ai_calls_open" ON "ai_calls" ("businessId", "phone") WHERE ${OPEN}`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "UQ_ai_calls_open"`);
  }
}
