import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Meta ad account per business, so ads on Facebook, Instagram and WhatsApp can be run from the dashboard. */
export class AddMetaAdsAccounts1790200000000 implements MigrationInterface {
  name = 'AddMetaAdsAccounts1790200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable('meta_ads_accounts')) return;
    await queryRunner.createTable(
      portableTable(queryRunner, {
        name: 'meta_ads_accounts',
        columns: [
          { name: 'id', type: 'varchar', length: '36', isPrimary: true, isGenerated: true, generationStrategy: 'uuid' },
          { name: 'businessId', type: 'varchar', length: '36' },
          { name: 'adAccountId', type: 'varchar', length: '40' },
          { name: 'accountName', type: 'varchar', length: '150' },
          { name: 'currency', type: 'varchar', length: '10', default: "'INR'" },
          { name: 'accessToken', type: 'text' },
          { name: 'pageId', type: 'varchar', length: '40', isNullable: true },
          { name: 'pageName', type: 'varchar', length: '150', isNullable: true },
          { name: 'instagramUserId', type: 'varchar', length: '40', isNullable: true },
          { name: 'createdAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
          { name: 'updatedAt', type: 'datetime', default: 'CURRENT_TIMESTAMP' },
        ],
      }),
      true,
    );
    await queryRunner.createIndex('meta_ads_accounts', new TableIndex({ columnNames: ['businessId'], isUnique: true }));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('meta_ads_accounts', true);
  }
}
