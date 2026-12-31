import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sales agents saved with timezone UTC, the old default taken from the server, move to India time: their quiet
 * hours (21:00 to 09:00) ran from 02:30 to 14:30 in India. No timezone counts as UTC too. Any other one stays.
 */
export class MoveSalesUtcToIndia1793000000000 implements MigrationInterface {
  name = 'MoveSalesUtcToIndia1793000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const isPg = queryRunner.connection.options.type === 'postgres';
    const configs = (await queryRunner.query(`SELECT "id", "schedule" FROM "sales_agent_configs"`)) as Array<{
      id: string;
      schedule: unknown;
    }>;
    for (const { id, schedule: saved } of configs) {
      // JSON kept as text on both databases; a jsonb column would arrive parsed.
      const schedule = (typeof saved === 'string' ? JSON.parse(saved) : saved) as Record<string, unknown> | null;
      if (!schedule || (schedule.timezone && schedule.timezone !== 'UTC')) continue;
      // Plain SQL: the query builder would find the entity and encode the JSON a second time.
      await queryRunner.query(
        `UPDATE "sales_agent_configs" SET "schedule" = ${isPg ? '$1' : '?'} WHERE "id" = ${isPg ? '$2' : '?'}`,
        [JSON.stringify({ ...schedule, timezone: 'Asia/Kolkata' }), id],
      );
    }
  }

  public async down(): Promise<void> {
    // Nothing to undo: which of the Asia/Kolkata rows were UTC before is not recorded.
  }
}
