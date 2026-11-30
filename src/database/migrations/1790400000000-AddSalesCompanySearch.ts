import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';

/** Which Discover search found each company, so every search can be opened on its own. */
export class AddSalesCompanySearch1790400000000 implements MigrationInterface {
  name = 'AddSalesCompanySearch1790400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasColumn('sales_agent_companies', 'searchId')) return;
    await queryRunner.addColumn(
      'sales_agent_companies',
      new TableColumn({ name: 'searchId', type: 'varchar', length: '36', isNullable: true }),
    );
    await queryRunner.createIndex(
      'sales_agent_companies',
      new TableIndex({ name: 'IDX_sales_companies_search', columnNames: ['businessId', 'searchId'] }),
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropIndex('sales_agent_companies', 'IDX_sales_companies_search');
    await queryRunner.dropColumn('sales_agent_companies', 'searchId');
  }
}
