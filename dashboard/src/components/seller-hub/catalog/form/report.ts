import { escapeCsvCell } from '../../../../utils/csv.ts';
import type { ImportResult } from './types';

export interface Problem {
  row: number;
  column: string;
  reason: string;
}

/** Every row of the file that was not saved, in its order. `notFound` is the reason for a SKU the catalog lacks. */
export const problemsOf = (result: ImportResult, notFound: (sku: string) => string): Problem[] =>
  [
    ...result.unknown.map(u => ({ row: u.row, column: 'SKU', reason: notFound(u.sku) })),
    ...result.errors.map(e => ({ row: e.row, column: e.column ?? '', reason: e.message })),
  ].sort((a, b) => a.row - b.row);

/** Starts with a byte-order mark: without it Excel does not read the file as UTF-8. */
export const problemsCsv = (headings: string[], problems: Problem[]) =>
  `\uFEFF${[headings, ...problems.map(p => [p.row, p.column, p.reason])]
    .map(cells => cells.map(escapeCsvCell).join(','))
    .join('\r\n')}`;
