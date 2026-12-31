import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Login accounts made by the super admin (login ID + password), and the link from the short-lived
 * API key a login issues to its account. Main connection, SQLite only (Postgres main uses
 * synchronize), and safe on a database that synchronize already shaped.
 */
export class AddUserAccounts1793000000000 implements MigrationInterface {
  name = 'AddUserAccounts1793000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS "user_accounts" (` +
        `"id" varchar PRIMARY KEY NOT NULL, ` +
        `"loginId" varchar(64) NOT NULL, ` +
        `"name" varchar(100) NOT NULL, ` +
        `"passwordHash" varchar(255) NOT NULL, ` +
        `"businessId" varchar(36), ` +
        `"role" varchar(20) NOT NULL DEFAULT ('operator'), ` +
        `"allowedFeatures" text, ` +
        `"isActive" boolean NOT NULL DEFAULT (1), ` +
        `"failedLogins" integer NOT NULL DEFAULT (0), ` +
        `"lockedUntil" datetime, ` +
        `"lastLoginAt" datetime, ` +
        `"createdAt" datetime NOT NULL DEFAULT (datetime('now')), ` +
        `"updatedAt" datetime NOT NULL DEFAULT (datetime('now'))` +
        `)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_user_accounts_loginId" ON "user_accounts" ("loginId")`,
    );
    if (!(await queryRunner.hasColumn('api_keys', 'accountId'))) {
      await queryRunner.query(`ALTER TABLE "api_keys" ADD COLUMN "accountId" varchar(36)`);
    }
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_api_keys_accountId" ON "api_keys" ("accountId")`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Login sessions without their accounts would be keys nobody can manage.
    await queryRunner.query(`DELETE FROM "api_keys" WHERE "accountId" IS NOT NULL`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_api_keys_accountId"`);
    if (await queryRunner.hasColumn('api_keys', 'accountId')) {
      await queryRunner.dropColumn('api_keys', 'accountId');
    }
    await queryRunner.dropTable('user_accounts', true);
  }
}
