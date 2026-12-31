import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Webhook secrets are now stored encrypted, which makes a 255-character secret about 385 characters long.
 * PostgreSQL enforces varchar(255), so the column becomes text. SQLite does not enforce the length.
 */
export class WidenWebhookSecret1793600000000 implements MigrationInterface {
  name = 'WidenWebhookSecret1793600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.dataSource.options.type !== 'postgres') return;
    await queryRunner.query('ALTER TABLE "webhooks" ALTER COLUMN "secret" TYPE text');
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (queryRunner.dataSource.options.type !== 'postgres') return;
    // Encrypted values do not fit back into varchar(255); keep them whole rather than cut them.
    await queryRunner.query('ALTER TABLE "webhooks" ALTER COLUMN "secret" TYPE varchar');
  }
}
