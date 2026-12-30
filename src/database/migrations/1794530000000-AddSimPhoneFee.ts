import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { portableColumn } from '../portable-table';

/** A monthly fee per paired SIM phone (plan 024): the price, and how far each phone is paid. */
export class AddSimPhoneFee1794530000000 implements MigrationInterface {
  name = 'AddSimPhoneFee1794530000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if ((await queryRunner.hasTable('sim_phones')) && !(await queryRunner.hasColumn('sim_phones', 'paidUntil'))) {
      await queryRunner.addColumn(
        'sim_phones',
        new TableColumn(portableColumn(queryRunner, { name: 'paidUntil', type: 'datetime', isNullable: true })),
      );
    }
    if (
      (await queryRunner.hasTable('wallet_settings')) &&
      !(await queryRunner.hasColumn('wallet_settings', 'simPhoneMonthPaise'))
    ) {
      await queryRunner.addColumn(
        'wallet_settings',
        new TableColumn({ name: 'simPhoneMonthPaise', type: 'integer', isNullable: false, default: 0 }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if ((await queryRunner.hasTable('sim_phones')) && (await queryRunner.hasColumn('sim_phones', 'paidUntil'))) {
      await queryRunner.dropColumn('sim_phones', 'paidUntil');
    }
    if (
      (await queryRunner.hasTable('wallet_settings')) &&
      (await queryRunner.hasColumn('wallet_settings', 'simPhoneMonthPaise'))
    ) {
      await queryRunner.dropColumn('wallet_settings', 'simPhoneMonthPaise');
    }
  }
}
