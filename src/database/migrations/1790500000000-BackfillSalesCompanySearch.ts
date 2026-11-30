import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Searches made before companies carried a searchId: each such search logged one `discover` row when
 * it finished, so the companies created after the previous search ended and before it ended are its own.
 */
export class BackfillSalesCompanySearch1790500000000 implements MigrationInterface {
  name = 'BackfillSalesCompanySearch1790500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const rows = await queryRunner.manager
      .createQueryBuilder()
      // Quoted: Postgres folds unquoted camelCase names to lower case.
      .select([
        'a."id" AS "id"',
        'a."businessId" AS "businessId"',
        'a."createdAt" AS "createdAt"',
        'a."details" AS "details"',
      ])
      .from('sales_agent_activity', 'a')
      .where('a."type" = :type', { type: 'discover' })
      .orderBy('a."createdAt"', 'ASC')
      .getRawMany<{ id: string; businessId: string; createdAt: Date | string; details: unknown }>();
    const previousEnd = new Map<string, Date | string>();
    for (const row of rows) {
      const details = (typeof row.details === 'string' ? JSON.parse(row.details) : row.details) as Record<
        string,
        unknown
      >;
      // Newer searches write `running` and tag their companies themselves; they also mark a time boundary.
      if (!('running' in (details ?? {}))) {
        const qb = queryRunner.manager
          .createQueryBuilder()
          .update('sales_agent_companies')
          .set({ searchId: row.id })
          .where('"businessId" = :businessId', { businessId: row.businessId })
          .andWhere('"searchId" IS NULL')
          .andWhere('"createdAt" <= :end', { end: row.createdAt });
        const start = previousEnd.get(row.businessId);
        if (start !== undefined) qb.andWhere('"createdAt" > :start', { start });
        await qb.execute();
      }
      previousEnd.set(row.businessId, row.createdAt);
    }
  }

  public async down(): Promise<void> {
    // Nothing to undo: dropping the searchId column (previous migration's down) removes the links.
  }
}
