import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';

/** One invoice number per business, and one ad lead per WhatsApp message (Meta repeats webhooks). */
export class HardenWaBusiness1792100000000 implements MigrationInterface {
  name = 'HardenWaBusiness1792100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('ad_referrals', 'messageId'))) {
      await queryRunner.addColumn(
        'ad_referrals',
        new TableColumn({ name: 'messageId', type: 'varchar', length: '191', isNullable: true }),
      );
      await queryRunner.createIndex(
        'ad_referrals',
        new TableIndex({ name: 'UQ_ad_referrals_message', columnNames: ['sessionId', 'messageId'], isUnique: true }),
      );
    }

    // Invoices already sent keep their number: with duplicates present the rule cannot be added, and
    // renumbering someone's accounts is not ours to do.
    const duplicates = (await queryRunner.query(
      'SELECT "businessId", "number" FROM "wa_invoices" GROUP BY "businessId", "number" HAVING COUNT(*) > 1',
    )) as unknown[];
    if (duplicates.length) {
      console.warn(`${duplicates.length} invoice number(s) are used twice; the unique rule was not added.`);
      return;
    }
    const table = await queryRunner.getTable('wa_invoices');
    if (table?.indices.some(i => i.name === 'UQ_wa_invoices_business_number')) return;
    await queryRunner.createIndex(
      'wa_invoices',
      new TableIndex({
        name: 'UQ_wa_invoices_business_number',
        columnNames: ['businessId', 'number'],
        isUnique: true,
      }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const invoices = await queryRunner.getTable('wa_invoices');
    if (invoices?.indices.some(i => i.name === 'UQ_wa_invoices_business_number'))
      await queryRunner.dropIndex('wa_invoices', 'UQ_wa_invoices_business_number');
    await queryRunner.dropIndex('ad_referrals', 'UQ_ad_referrals_message');
    await queryRunner.dropColumn('ad_referrals', 'messageId');
  }
}
