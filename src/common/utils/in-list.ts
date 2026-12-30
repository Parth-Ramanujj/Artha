import { Raw, type FindOperator } from 'typeorm';
import { isMainPostgres } from './column-types';

/**
 * `In()` for a list of any length, on the main database: one parameter instead of one per id.
 * json_each over a text list is SQLite only; Postgres (MAIN_DATABASE_TYPE=postgres) takes the array itself.
 */
export const inList = (ids: string[]): FindOperator<string> =>
  (isMainPostgres()
    ? Raw(column => `${column} = ANY(:inListIds)`, { inListIds: ids })
    : Raw(column => `${column} IN (SELECT value FROM json_each(:inListIds))`, {
        inListIds: JSON.stringify(ids),
      })) as FindOperator<string>;
