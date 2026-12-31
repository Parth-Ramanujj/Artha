import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A customer's STOP is now respected by default. Saved settings held "off" because that was the old default,
 * not a choice anyone can be shown to have made, so it is switched on once for all; it can be turned off again.
 */
export class EnableAutoStop1792200000000 implements MigrationInterface {
  name = 'EnableAutoStop1792200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable('growth_settings'))) return;
    await queryRunner.query('UPDATE "growth_settings" SET "autoStopEnabled" = TRUE');
  }

  public async down(): Promise<void> {
    // Who had it off before is not recorded, and switching opt-outs off for everyone would be worse.
  }
}
