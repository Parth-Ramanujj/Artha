import { MigrationInterface, QueryRunner, TableColumn, TableIndex } from 'typeorm';

const INDEX = 'UQ_feedback_ratingRequestId';

/** The message that asked for a rating, unique, so one question gives at most one rating. */
export class AddFeedbackRatingRequest1793300000000 implements MigrationInterface {
  name = 'AddFeedbackRatingRequest1793300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasColumn('feedback', 'ratingRequestId'))) {
      await queryRunner.addColumn(
        'feedback',
        new TableColumn({ name: 'ratingRequestId', type: 'varchar', length: '36', isNullable: true }),
      );
    }
    const table = await queryRunner.getTable('feedback');
    if (!table?.indices.some(i => i.name === INDEX)) {
      await queryRunner.createIndex(
        'feedback',
        new TableIndex({ name: INDEX, columnNames: ['ratingRequestId'], isUnique: true }),
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.dropIndex('feedback', INDEX);
    await queryRunner.dropColumn('feedback', 'ratingRequestId');
  }
}
