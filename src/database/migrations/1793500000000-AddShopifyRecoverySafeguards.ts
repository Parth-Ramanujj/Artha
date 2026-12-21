import { MigrationInterface, QueryRunner, TableColumn, TableColumnOptions } from 'typeorm';
import { portableColumn } from '../portable-table';

/**
 * Adds abandoned-cart reminder safeguards (24h per-phone cooldown, quiet hours) and Meta
 * template + retry tracking columns to the Shopify tables.
 */
export class AddShopifyRecoverySafeguards1793500000000 implements MigrationInterface {
  name = 'AddShopifyRecoverySafeguards1793500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const storeColumns: TableColumnOptions[] = [
      { name: 'recoveryCooldownHours', type: 'integer', default: 24 },
      { name: 'quietHoursEnabled', type: 'boolean', default: true },
      { name: 'quietStart', type: 'varchar', length: '5', default: "'21:00'" },
      { name: 'quietEnd', type: 'varchar', length: '5', default: "'09:00'" },
      { name: 'timezone', type: 'varchar', length: '64', default: "'Asia/Kolkata'" },
      { name: 'metaTemplate', type: 'text', isNullable: true },
    ];
    for (const col of storeColumns) {
      if (!(await queryRunner.hasColumn('shopify_stores', col.name))) {
        await queryRunner.addColumn('shopify_stores', new TableColumn(portableColumn(queryRunner, col)));
      }
    }

    if (!(await queryRunner.hasColumn('shopify_checkouts', 'attempts'))) {
      await queryRunner.addColumn(
        'shopify_checkouts',
        new TableColumn(portableColumn(queryRunner, { name: 'attempts', type: 'integer', default: 0 })),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('shopify_checkouts', 'attempts')) {
      await queryRunner.dropColumn('shopify_checkouts', 'attempts');
    }
    for (const name of [
      'metaTemplate',
      'timezone',
      'quietEnd',
      'quietStart',
      'quietHoursEnabled',
      'recoveryCooldownHours',
    ]) {
      if (await queryRunner.hasColumn('shopify_stores', name)) {
        await queryRunner.dropColumn('shopify_stores', name);
      }
    }
  }
}
