import { MigrationInterface, QueryRunner, TableColumn, TableColumnOptions } from 'typeorm';
import { portableColumn } from '../portable-table';

const COLUMNS: TableColumnOptions[] = [
  { name: 'fileKey', type: 'varchar', length: '200', isNullable: true },
  { name: 'mimeType', type: 'varchar', length: '40', isNullable: true },
  { name: 'sizeBytes', type: 'integer', isNullable: true },
  { name: 'uploadedAt', type: 'varchar', length: '24', isNullable: true },
  { name: 'uploadedBy', type: 'varchar', length: '100', isNullable: true },
];

/** Seller Hub: where the encrypted copy of a paper is stored. */
export class AddSellerDocumentFiles1794200000000 implements MigrationInterface {
  name = 'AddSellerDocumentFiles1794200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const col of COLUMNS) {
      if (!(await queryRunner.hasColumn('seller_documents', col.name))) {
        await queryRunner.addColumn('seller_documents', new TableColumn(portableColumn(queryRunner, col)));
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const { name } of COLUMNS) {
      if (await queryRunner.hasColumn('seller_documents', name)) {
        await queryRunner.dropColumn('seller_documents', name);
      }
    }
  }
}
