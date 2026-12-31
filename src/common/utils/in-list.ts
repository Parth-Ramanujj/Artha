import { Raw, type FindOperator } from 'typeorm';

/** `In()` for a list of any length, on the main (always SQLite) database: one parameter instead of one per id. */
export const inList = (ids: string[]): FindOperator<string> =>
  Raw(column => `${column} IN (SELECT value FROM json_each(:inListIds))`, {
    inListIds: JSON.stringify(ids),
  }) as FindOperator<string>;
