import type { Repository } from 'typeorm';
import type { SellerOrder } from '../entities/seller-order.entity';

const CHUNK = 200;

export interface OrderChange {
  id: string;
  set: Partial<SellerOrder>;
}

/** Gives many orders each its own values, in few statements. `only`: a condition an order must still meet. */
export async function setMany(repo: Repository<SellerOrder>, changes: OrderChange[], only = '1 = 1'): Promise<void> {
  const { driver } = repo.manager.connection;
  for (let i = 0; i < changes.length; i += CHUNK) {
    const part = changes.slice(i, i + CHUNK);
    const params: Record<string, unknown> = {};
    const set: Record<string, () => string> = {};
    for (const field of new Set(part.flatMap(c => Object.keys(c.set) as (keyof SellerOrder)[]))) {
      const column = repo.metadata.findColumnWithPropertyName(field)!;
      const cases = part.flatMap((change, n) => {
        if (!(field in change.set)) return [];
        params[`id${n}`] = change.id;
        params[`${field}${n}`] = driver.preparePersistentValue(change.set[field], column);
        return [`WHEN :id${n} THEN :${field}${n}`];
      });
      const name = driver.escape(column.databaseName);
      set[field] = () => `CASE id ${cases.join(' ')} ELSE ${name} END`;
    }
    await repo
      .createQueryBuilder()
      .update()
      .set(set)
      .where('id IN (:...ids)', { ids: part.map(c => c.id) })
      .andWhere(only)
      .setParameters(params)
      .execute();
  }
}
