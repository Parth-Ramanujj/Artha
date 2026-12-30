import { MigrationInterface, QueryRunner, TableIndex } from 'typeorm';
import { portableTable } from '../portable-table';

/** Seller Hub: the details of each business, and a record of each of its papers. */
export class AddSellerDocuments1794100000000 implements MigrationInterface {
  name = 'AddSellerDocuments1794100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const text = (length: string) => ({ type: 'varchar', length, isNullable: true });
    const now = { type: 'datetime', default: 'CURRENT_TIMESTAMP' } as const;

    if (!(await queryRunner.hasTable('seller_profiles'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'seller_profiles',
          columns: [
            { name: 'businessId', type: 'varchar', length: '36', isPrimary: true },
            { name: 'legalName', ...text('150') },
            { name: 'businessType', ...text('20') },
            { name: 'gstin', ...text('15') },
            { name: 'enrolmentId', ...text('30') },
            { name: 'pan', ...text('10') },
            { name: 'brandName', ...text('100') },
            { name: 'trademarkNo', ...text('40') },
            { name: 'bankHolder', ...text('150') },
            { name: 'bankLast4', ...text('4') },
            { name: 'bankIfsc', ...text('11') },
            { name: 'email', ...text('200') },
            { name: 'phone', ...text('20') },
            { name: 'addresses', type: 'text' },
            { name: 'updatedAt', ...now },
          ],
        }),
        true,
      );
    }

    if (!(await queryRunner.hasTable('seller_documents'))) {
      await queryRunner.createTable(
        portableTable(queryRunner, {
          name: 'seller_documents',
          columns: [
            { name: 'id', type: 'varchar', length: '36', isPrimary: true, generationStrategy: 'uuid' },
            { name: 'businessId', type: 'varchar', length: '36' },
            { name: 'type', type: 'varchar', length: '40' },
            { name: 'label', ...text('100') },
            { name: 'number', ...text('60') },
            { name: 'expiresOn', ...text('10') },
            { name: 'notifiedStage', type: 'integer', isNullable: true },
            { name: 'notes', type: 'text', isNullable: true },
            { name: 'createdAt', ...now },
            { name: 'updatedAt', ...now },
          ],
        }),
        true,
      );
      await queryRunner.createIndex(
        'seller_documents',
        new TableIndex({ name: 'IDX_seller_documents_business', columnNames: ['businessId'] }),
      );
      await queryRunner.createIndex(
        'seller_documents',
        new TableIndex({ name: 'IDX_seller_documents_expires', columnNames: ['expiresOn'] }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropTable('seller_documents', true);
    await queryRunner.dropTable('seller_profiles', true);
  }
}
