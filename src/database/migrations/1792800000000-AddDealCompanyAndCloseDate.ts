import { MigrationInterface, QueryRunner } from 'typeorm';

/** expectedCloseDate is a calendar day as text (YYYY-MM-DD), so no time zone can move it. */
export class AddDealCompanyAndCloseDate1792800000000 implements MigrationInterface {
  name = 'AddDealCompanyAndCloseDate1792800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('deals', 'company'))) {
      await queryRunner.query(`ALTER TABLE "deals" ADD COLUMN "company" varchar(255)`);
    }
    if (!(await queryRunner.hasColumn('deals', 'expectedCloseDate'))) {
      await queryRunner.query(`ALTER TABLE "deals" ADD COLUMN "expectedCloseDate" varchar(10)`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "deals" DROP COLUMN "expectedCloseDate"`);
    await queryRunner.query(`ALTER TABLE "deals" DROP COLUMN "company"`);
  }
}
