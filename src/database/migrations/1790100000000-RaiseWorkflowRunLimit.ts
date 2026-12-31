import { MigrationInterface, QueryRunner } from 'typeorm';

// The old default of 5 dropped (not queued) chats beyond 5 at the same instant. The dashboard never
// exposed the field, so a 5 is the untouched default: raise it. Custom values are left alone.
export class RaiseWorkflowRunLimit1790100000000 implements MigrationInterface {
  name = 'RaiseWorkflowRunLimit1790100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "workflow_definitions" SET "maxConcurrentRuns" = 50 WHERE "maxConcurrentRuns" = 5`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "workflow_definitions" SET "maxConcurrentRuns" = 5 WHERE "maxConcurrentRuns" = 50`);
  }
}
