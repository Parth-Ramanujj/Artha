import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Seller Hub: the marketplace list of the server, and each business's applications. */
export class AddSellerHub1794000000000 implements MigrationInterface {
  name = 'AddSellerHub1794000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const url = { type: 'varchar', length: '500', isNullable: true } as const;
    const now = { type: 'datetime', default: 'CURRENT_TIMESTAMP' } as const;

    if (!(await queryRunner.hasTable('seller_platforms'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'seller_platforms',
          columns: [
            { name: 'id', type: 'varchar', length: '40', isPrimary: true },
            { name: 'name', type: 'varchar', length: '80' },
            { name: 'category', type: 'varchar', length: '20' },
            { name: 'needsApproval', type: 'boolean', default: false },
            { name: 'modes', type: 'text' },
            { name: 'capabilities', type: 'text' },
            { name: 'apiNote', type: 'text' },
            { name: 'requirements', type: 'text' },
            { name: 'feeNotes', type: 'text' },
            { name: 'feeRules', type: 'text' },
            { name: 'gstOnFeesPct', type: 'float', default: 18 },
            { name: 'listingRules', type: 'text' },
            { name: 'imageRules', type: 'text' },
            { name: 'dispatchSlaHours', type: 'integer', default: 48 },
            { name: 'signupUrl', ...url },
            { name: 'panelUrl', ...url },
            { name: 'feeSourceUrl', ...url },
            { name: 'docsSourceUrl', ...url },
            { name: 'lastVerifiedAt', type: 'varchar', length: '10' },
            { name: 'isActive', type: 'boolean', default: true },
            { name: 'sortOrder', type: 'integer', default: 0 },
            { name: 'createdAt', ...now },
            { name: 'updatedAt', ...now },
          ],
        }),
        true,
      );
    }

    if (!(await queryRunner.hasTable('seller_channels'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'seller_channels',
          columns: [
            { name: 'id', type: 'varchar', length: '36', isPrimary: true, generationStrategy: 'uuid' },
            { name: 'businessId', type: 'varchar', length: '36' },
            { name: 'platformId', type: 'varchar', length: '40' },
            { name: 'status', type: 'varchar', length: '20', default: "'not_started'" },
            { name: 'appliedOn', type: 'varchar', length: '10', isNullable: true },
            { name: 'sellerId', type: 'varchar', length: '80', isNullable: true },
            { name: 'contact', type: 'varchar', length: '200', isNullable: true },
            { name: 'notes', type: 'text', isNullable: true },
            { name: 'doneSteps', type: 'text' },
            { name: 'createdAt', ...now },
            { name: 'updatedAt', ...now },
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'seller_channels',
        new TableIndex({
          name: 'UQ_seller_channels_business_platform',
          columnNames: ['businessId', 'platformId'],
          isUnique: true,
        }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('seller_channels', true);
    await queryRunner.dropTable('seller_platforms', true);
  }
}
