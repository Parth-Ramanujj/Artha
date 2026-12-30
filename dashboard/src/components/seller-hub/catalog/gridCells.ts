import { rupees } from '../../../utils/walletFormat.ts';
import { paiseOf, rupeesText } from '../money.ts';
import type { CatalogField, FieldValue } from './form/types';
import { CELL_ERROR_LABEL, SHEET_COLUMN_LABEL, type Issue } from './labels.ts';
import type { CatalogRow, CellChange, Column, Edit, Edits, Filters, ProductEdits } from './types';

/** SKU and product name: always shown, and they stay in view while the sheet moves sideways. */
export const FROZEN = 2;

const widthOf = ({ key, type, multiline }: CatalogField) =>
  key === 'name' ? 240 : multiline ? 260 : type === 'text' ? 150 : 125;

/** The columns of the sheet: the fields of the API, with the photos and the stock of all warehouses. */
export function columnsOf(fields: (CatalogField & Partial<Column>)[]): Column[] {
  const calculated = (key: keyof typeof SHEET_COLUMN_LABEL): Column => ({
    key,
    level: 'sku',
    label: SHEET_COLUMN_LABEL[key],
    type: 'number',
    max: Infinity,
    readOnly: true,
    width: 125,
  });
  return fields.flatMap(f => {
    const column = { ...f, width: widthOf(f) };
    return f.key === 'name'
      ? [column, calculated('photos')]
      : f.key === 'stock'
        ? [column, calculated('stockTotal')]
        : [column];
  });
}

/** A field of the product is one cell for all its SKUs. */
export const cellId = (row: CatalogRow, column: Column) =>
  column.level === 'sku' ? `${column.key} ${row.id}` : column.key;

/** A saved value as it is typed. */
const typed = (value: FieldValue, column: Column) =>
  column.type === 'money' ? rupeesText(value as number | null) : String(value ?? '');

/** The text of a cell for typing and copying: "1180.50". */
export function textOf(row: CatalogRow, column: Column, edits: ProductEdits | undefined): string {
  const edit = edits?.[cellId(row, column)];
  return edit?.text ?? typed(edit ? edit.value : row[column.key], column);
}

/** The text of a cell for reading: "₹1,180.50". */
export function shownText(row: CatalogRow, column: Column, edits: ProductEdits | undefined): string {
  const edit = edits?.[cellId(row, column)];
  if (edit?.text !== undefined) return edit.text;
  const value = edit ? edit.value : row[column.key];
  if (value === null) return '';
  if (column.type === 'money') return rupees(value as number);
  if (column.type === 'percent') return `${value}%`;
  return column.type === 'number' ? value.toLocaleString('en-IN') : String(value);
}

/** Reads what was typed or pasted. Limits and check digits are the server's to check. */
export function readCell(column: Column, text: string): Edit {
  const wrong = (error: string): Edit => ({ value: null, text, error });
  if (!text.trim()) return column.required ? wrong(CELL_ERROR_LABEL.empty) : { value: null };
  if (column.type === 'text')
    return { value: (column.multiline ? text.replace(/\r\n?/g, '\n') : text.replace(/\s+/g, ' ')).trim() };
  if (column.type === 'money') {
    const paise = paiseOf(text);
    return Number.isNaN(paise) ? wrong(CELL_ERROR_LABEL.money) : { value: paise };
  }
  const plain = text.replace(/[,%\s]/g, '');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(plain)) return wrong(CELL_ERROR_LABEL.number);
  if (!column.decimals && !Number.isInteger(Number(plain))) return wrong(CELL_ERROR_LABEL.whole);
  return { value: Number(plain) };
}

/** The change that this text makes in a cell. */
export function changeOf(row: CatalogRow, column: Column, text: string): CellChange {
  const edit = readCell(column, text);
  const asSaved = !edit.error && edit.value === row[column.key];
  return { productId: row.productId, cell: cellId(row, column), edit: asSaved ? undefined : edit };
}

export const sameEdit = (a: Edit | undefined, b: Edit | undefined) =>
  a === b || (!!a && !!b && a.value === b.value && a.text === b.text && a.error === b.error);

/** Cells from top to bottom and from left to right, both ends included. */
export interface Block {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * Puts a copied table into the sheet, starting at the top left of the block. A block that the table fits into a
 * whole number of times is filled, as in Excel: so one value fills all of it.
 */
export function pasteChanges(rows: CatalogRow[], columns: Column[], block: Block, table: string[][]) {
  const across = table.reduce((most, cells) => Math.max(most, cells.length), 1);
  const fill = (marked: number, copied: number) => (marked % copied ? copied : marked);
  const height = fill(block.bottom - block.top + 1, table.length);
  const width = fill(block.right - block.left + 1, across);
  const filled: Block = {
    top: block.top,
    bottom: Math.min(block.top + height, rows.length) - 1,
    left: block.left,
    right: Math.min(block.left + width, columns.length) - 1,
  };
  const readOnly = new Set<Column>();
  const changes = new Map<string, CellChange>();
  for (const [r, row] of rows.slice(filled.top, filled.bottom + 1).entries())
    for (const [c, column] of columns.slice(filled.left, filled.right + 1).entries()) {
      const text = table[r % table.length][c % across];
      if (column.readOnly) readOnly.add(column);
      if (column.readOnly || text === undefined) continue;
      const change = changeOf(row, column, text);
      const id = `${change.productId} ${change.cell}`;
      // The rows of one product share its fields. The one row that has something new counts, but not two that differ.
      const first = changes.get(id);
      if (!first?.edit) changes.set(id, change);
      else if (change.edit && !sameEdit(first.edit, change.edit))
        changes.set(id, { ...change, edit: { value: null, text, error: CELL_ERROR_LABEL.different } });
    }
  return {
    changes: [...changes.values()],
    readOnly: [...readOnly],
    filled,
    /** Part of the table lies outside the sheet. */
    cut: block.top + height > rows.length || block.left + width > columns.length,
  };
}

const CELL = /"([^"]*(?:""[^"]*)*)"(?![^\t\n])|[^\t\n]*/y;

/** The text that Excel and Google Sheets put on the clipboard. A cell with a line break or a tab is in quotes. */
export function parseTable(text: string): string[][] {
  const source = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const rows: string[][] = [[]];
  for (let at = 0; ; at++) {
    CELL.lastIndex = at;
    const [all, quoted] = CELL.exec(source)!;
    rows[rows.length - 1].push(quoted === undefined ? all : quoted.replaceAll('""', '"'));
    at += all.length;
    if (at >= source.length) return rows;
    if (source[at] === '\n') rows.push([]);
  }
}

/** The marked cells as Excel and Google Sheets read them. */
export function copyText(rows: CatalogRow[], columns: Column[], block: Block, edits: Edits): string {
  return rows
    .slice(block.top, block.bottom + 1)
    .map(row =>
      columns
        .slice(block.left, block.right + 1)
        .map(column => {
          const text = textOf(row, column, edits.get(row.productId));
          return /["\t\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
        })
        .join('\t'),
    )
    .join('\n');
}

/** What each filter looks for, by the rules of the API (ISSUE_SQL), and the column where it is filled in. */
export const ISSUE: Record<Issue, { column: string; lacks: (row: CatalogRow) => boolean }> = {
  photo: { column: 'photos', lacks: row => !row.photos },
  price: { column: 'pricePaise', lacks: row => row.pricePaise === null },
  mrp: { column: 'mrpPaise', lacks: row => row.mrpPaise === null },
  cost: { column: 'costPaise', lacks: row => row.costPaise === null },
  hsn: { column: 'hsn', lacks: row => row.hsn === null },
  gst: { column: 'gstRate', lacks: row => row.gstRate === null },
  weight: { column: 'weightG', lacks: row => row.weightG === null },
  ean: { column: 'ean', lacks: row => row.ean === null },
  category: { column: 'category', lacks: row => row.category === null },
  fssai: { column: 'fssaiNo', lacks: row => row.shelfLifeDays !== null && row.fssaiNo === null },
  stock: { column: 'stock', lacks: row => row.stockTotal <= Number(row.lowStockAt ?? 0) },
};
export const isIssue = (text: string): text is Issue => Object.hasOwn(ISSUE, text);

/**
 * The rows as they are saved decide, not the unsaved edits: a row must not go away while it is filled in. `typing`: the
 * SKU that stays in any case, because its row can be saved while another cell of it is being typed in.
 */
export function filterRows(
  rows: CatalogRow[],
  { q, category, issue }: Omit<Filters, 'status'>,
  typing: string | null = null,
): CatalogRow[] {
  const text = q.toLowerCase();
  const lacks = isIssue(issue) ? ISSUE[issue].lacks : null;
  if (!text && !category && !lacks) return rows;
  return rows.filter(
    row =>
      row.id === typing ||
      ((!category || row.category === category) &&
        (!lacks || lacks(row)) &&
        (!text || [row.sku, row.name, row.brand].some(v => v !== null && String(v).toLowerCase().includes(text)))),
  );
}
