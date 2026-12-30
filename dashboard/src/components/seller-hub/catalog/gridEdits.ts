import type { FieldValue } from './form/types';
import { sameEdit } from './gridCells.ts';
import type { CatalogRow, CellChange, Edit, Edits, ProductChange, ProductEdits, SaveError } from './types';

/** One thing the person did, such as a paste of many cells. */
type Step = (CellChange & { before: Edit | undefined })[];

export interface SheetState {
  edits: Edits;
  undo: Step[];
  redo: Step[];
  /** Why the server refused a product, until it is changed again. By product and cell; '' is the product itself. */
  refused: ReadonlyMap<string, Readonly<Record<string, string>>>;
}

export const NO_EDITS: SheetState = { edits: new Map(), undo: [], redo: [], refused: new Map() };

export type SheetAction =
  | { type: 'change'; changes: CellChange[] }
  | { type: 'undo' | 'redo' }
  /** The products of `saved` are saved with these edits; what was typed since then stays. `rows`: before the save. */
  | { type: 'saved'; saved: Edits; errors: SaveError[]; rows: CatalogRow[] }
  /** These cells are no longer in the catalog. */
  | { type: 'forget'; lost: Pick<CellChange, 'productId' | 'cell'>[] };

function apply(state: SheetState, changes: CellChange[]): SheetState {
  const edits = new Map(state.edits);
  const refused = new Map(state.refused);
  const touched = new Map<string, Record<string, Edit>>(); // copied once for each product, not for each cell
  for (const { productId, cell, edit } of changes) {
    const cells = touched.get(productId) ?? { ...edits.get(productId) };
    if (edit) cells[cell] = edit;
    else delete cells[cell];
    touched.set(productId, cells);
  }
  for (const [productId, cells] of touched) {
    if (Object.keys(cells).length) edits.set(productId, cells);
    else edits.delete(productId);
    refused.delete(productId);
  }
  return { ...state, edits, refused };
}

const withoutChanges = (steps: Step[], gone: (change: CellChange) => boolean) =>
  steps.map(step => step.filter(change => !gone(change))).filter(step => step.length);

export function sheetReducer(state: SheetState, action: SheetAction): SheetState {
  switch (action.type) {
    case 'change': {
      const step = action.changes
        .map(change => ({ ...change, before: state.edits.get(change.productId)?.[change.cell] }))
        .filter(change => !sameEdit(change.before, change.edit));
      return step.length ? { ...apply(state, step), undo: [...state.undo, step], redo: [] } : state;
    }
    case 'undo': {
      const step = state.undo.at(-1);
      if (!step) return state;
      const back = step.map(({ before, ...change }) => ({ ...change, edit: before }));
      return { ...apply(state, back), undo: state.undo.slice(0, -1), redo: [...state.redo, step] };
    }
    case 'redo': {
      const step = state.redo.at(-1);
      if (!step) return state;
      return { ...apply(state, step), undo: [...state.undo, step], redo: state.redo.slice(0, -1) };
    }
    case 'saved': {
      const isSaved = ({ productId }: CellChange) => action.saved.has(productId);
      const before = new Map(action.rows.flatMap(row => [[row.productId, row] as const, [row.id, row] as const]));
      const done = [...action.saved].flatMap(([productId, cells]) =>
        Object.keys(cells).flatMap((cell): CellChange[] => {
          const now = state.edits.get(productId)?.[cell];
          if (now) return now === cells[cell] ? [{ productId, cell, edit: undefined }] : [];
          // Undone, or typed back, while the save ran: the old value is now the one that is not saved.
          const row = before.get(cell.split(' ')[1] ?? productId);
          return row ? [{ productId, cell, edit: { value: row[cell.split(' ')[0]] } }] : [];
        }),
      );
      const next = apply(state, done);
      const wrong = new Map<string, Record<string, string>>();
      for (const { productId, skuId, field, message } of action.errors) {
        if (!next.edits.has(productId)) continue; // undone while the save ran: the sheet shows what is saved
        const cell = field ? (skuId ? `${field} ${skuId}` : field) : '';
        wrong.set(productId, { ...wrong.get(productId), [cell]: message });
      }
      const refused = new Map([...next.refused, ...wrong]);
      return { ...next, refused, undo: withoutChanges(state.undo, isSaved), redo: withoutChanges(state.redo, isSaved) };
    }
    case 'forget': {
      const lost = new Set(action.lost.map(({ productId, cell }) => `${productId} ${cell}`));
      const isLost = ({ productId, cell }: CellChange) => lost.has(`${productId} ${cell}`);
      const next = apply(
        state,
        action.lost.map(cell => ({ ...cell, edit: undefined })),
      );
      return { ...next, undo: withoutChanges(state.undo, isLost), redo: withoutChanges(state.redo, isLost) };
    }
  }
}

/** The row of a cell; -1: not among these rows. */
export function rowOfCell(rows: CatalogRow[], { productId, cell }: Pick<CellChange, 'productId' | 'cell'>): number {
  const skuId = cell.split(' ')[1];
  return rows.findIndex(row => row.productId === productId && (!skuId || row.id === skuId));
}

/** Edits of products and SKUs that somebody else deleted or archived. `known`: the ids of all there are. */
export function lostCells(edits: Edits, known: ReadonlySet<string>) {
  return [...edits].flatMap(([productId, cells]) =>
    Object.keys(cells)
      .filter(cell => !known.has(productId) || !known.has(cell.split(' ')[1] ?? productId))
      .map(cell => ({ productId, cell })),
  );
}

/** The first problem of each product that cannot be saved as it is. */
export function problemsOf({ edits, refused }: SheetState) {
  return [...edits].flatMap(([productId, cells]) => {
    const unread = Object.entries(cells).find(([, edit]) => edit.error);
    const [cell, message] = unread
      ? [unread[0], unread[1].error!]
      : (Object.entries(refused.get(productId) ?? {})[0] ?? []);
    return cell === undefined || message === undefined ? [] : [{ productId, cell, message }];
  });
}

/** Without the products that have a cell that cannot be read. */
export const savable = (edits: Edits): Edits =>
  new Map([...edits].filter(([, cells]) => !Object.values(cells).some(edit => edit.error)));

function toProduct(productId: string, cells: ProductEdits): ProductChange {
  const fields: Record<string, FieldValue> = {};
  const skus = new Map<string, Record<string, FieldValue>>();
  for (const [cell, { value }] of Object.entries(cells)) {
    const [key, skuId] = cell.split(' ');
    if (skuId) skus.set(skuId, { ...skus.get(skuId), [key]: value });
    else fields[key] = value;
  }
  return {
    productId,
    ...(Object.keys(fields).length && { fields }),
    ...(skus.size && { skus: [...skus].map(([id, values]) => ({ id, fields: values })) }),
  };
}

/** What to send, in parts of at most `limit` rows. A product is never in two parts. */
export function saveParts(edits: Edits, limit = 5000): ProductChange[][] {
  const parts: ProductChange[][] = [];
  let rows = limit;
  for (const [productId, cells] of edits) {
    const product = toProduct(productId, cells);
    const size = Math.max(1, product.skus?.length ?? 0);
    if (rows + size > limit) {
      parts.push([]);
      rows = 0;
    }
    parts[parts.length - 1].push(product);
    rows += size;
  }
  return parts;
}

/** The rows with what was just saved, until the server sends them again. */
export const withSaved = (rows: CatalogRow[], saved: Edits): CatalogRow[] =>
  rows.map(row => {
    const cells = saved.get(row.productId);
    if (!cells) return row;
    const next = { ...row };
    for (const [cell, { value }] of Object.entries(cells)) {
      const [key, skuId] = cell.split(' ');
      if (!skuId || skuId === row.id) next[key] = value;
    }
    next.stockTotal += next.stock - row.stock;
    return next;
  });
