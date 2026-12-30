import { In, type FindOperator } from 'typeorm';

const SIZE = 400;

/** Reads rows for a list of any length: PostgreSQL and SQLite both refuse a statement with too many values. */
export async function inChunks<T>(values: string[], read: (part: FindOperator<string>) => Promise<T[]>): Promise<T[]> {
  const unique = [...new Set(values)];
  const rows: T[] = [];
  for (let i = 0; i < unique.length; i += SIZE)
    rows.push(...(await read(In(unique.slice(i, i + SIZE)) as FindOperator<string>)));
  return rows;
}
