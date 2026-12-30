import { paiseOf, rupeesText } from '../../money.ts';
import type { PROBLEM_LABEL } from './labels';
import type { CatalogField, FieldError, FieldValue, FormProduct, NewSku, UpdateProduct } from './types';

/**
 * What the person typed, laid over what is saved. A field that nobody touched so follows the server, for example
 * when the AI texts are saved from the same window.
 */
export interface Draft {
  /** By keyOf(). */
  texts: Record<string, string>;
  /** Ids of the rows that have no SKU on the server yet. */
  added: string[];
  /** SKU ids to delete with the next save. */
  removed: string[];
}

export const EMPTY: Draft = { texts: {}, added: [], removed: [] };
/** The row a new product starts with. */
export const FIRST_ROW = 'new-0';

/** A field of the product (row null), or of one SKU. */
export const keyOf = (row: string | null, field: string) => (row === null ? field : `${row}.${field}`);

/** A value as text for its input. The bullet points are kept as "a|b" and typed as lines. */
export function textOf(field: CatalogField, value: FieldValue): string {
  if (field.type === 'money') return rupeesText(value as number | null);
  if (field.key === 'bullets') return splitBullets(String(value ?? '')).join('\n');
  return String(value ?? '');
}

const splitBullets = (text: string) =>
  text
    .split(/[|\n]/)
    .map(b => b.trim())
    .filter(Boolean);

/** The value to send. null: empty. NaN: not a number. */
export function valueOf(field: CatalogField, text: string): FieldValue {
  if (field.type === 'money') return paiseOf(text);
  if (field.key === 'bullets') return splitBullets(text).join('|') || null;
  if (field.type === 'text') return text.trim() || null;
  const plain = text.replace(/[,%\s]/g, '');
  return plain ? (/^\d+(\.\d+)?$/.test(plain) ? Number(plain) : NaN) : null;
}

/** The saved product as the texts of its inputs. */
export function savedTexts(fields: CatalogField[], product: FormProduct | undefined): Record<string, string> {
  const texts: Record<string, string> = {};
  if (!product) return texts;
  for (const f of fields)
    if (f.level === 'product') texts[f.key] = textOf(f, product[f.key] as FieldValue);
    else for (const sku of product.skus) texts[keyOf(sku.id, f.key)] = textOf(f, sku[f.key]);
  return texts;
}

/** Whether something was typed, added or taken away. A new product starts with one empty row. */
export const isDirty = (saved: Record<string, string>, draft: Draft, isNew: boolean) =>
  Object.entries(draft.texts).some(([key, text]) => text !== (saved[key] ?? '')) ||
  draft.removed.length > 0 ||
  draft.added.length > (isNew ? 1 : 0);

/** What changed, for PUT products/:id, and the fields that cannot be sent as they are. */
export function changesOf(
  fields: CatalogField[],
  saved: Record<string, string>,
  draft: Draft,
  skuIds: string[],
): { body: UpdateProduct; wrong: Record<string, keyof typeof PROBLEM_LABEL> } {
  const wrong: Record<string, keyof typeof PROBLEM_LABEL> = {};
  const read = (row: string | null) => {
    const values: Record<string, FieldValue> = {};
    for (const f of fields) {
      const key = keyOf(row, f.key);
      const text = draft.texts[key];
      if (f.level !== (row === null ? 'product' : 'sku') || f.key === 'sku') continue;
      if (text === undefined || text === (saved[key] ?? '')) continue;
      const value = valueOf(f, text);
      if (Number.isNaN(value)) wrong[key] = 'number';
      values[f.key] = value;
    }
    return values;
  };
  const body: UpdateProduct = {};
  const own = read(null);
  if (Object.keys(own).length) body.fields = own;
  const skus = skuIds
    .filter(id => !draft.removed.includes(id))
    .map(id => ({ id, fields: read(id) }))
    .filter(s => Object.keys(s.fields).length);
  if (skus.length) body.skus = skus;
  const addSkus: NewSku[] = draft.added.map(row => {
    const sku = plainSku(draft.texts[keyOf(row, 'sku')] ?? '');
    if (!sku) wrong[keyOf(row, 'sku')] = 'sku';
    return { sku, fields: read(row) };
  });
  if (addSkus.length) body.addSkus = addSkus;
  if (draft.removed.length) body.removeSkuIds = draft.removed;
  return { body, wrong };
}

/** As the API keeps a SKU. */
export const plainSku = (text: string) => text.trim().replace(/\s+/g, ' ');

/** The errors of a refused save at their inputs, and those that have none. `rows`: the id of each SKU shown. */
export function placeErrors(errors: FieldError[], fields: CatalogField[], rows: Map<string, string>) {
  const marks: Record<string, string> = {};
  const rest: string[] = [];
  for (const { sku, field, message } of errors) {
    const level = fields.find(f => f.key === field)?.level;
    const row = sku === null ? undefined : rows.get(sku);
    if (field && level === 'product') marks[field] ??= message;
    else if (field && level === 'sku' && row) marks[keyOf(row, field)] ??= message;
    else rest.push(message);
  }
  return { marks, rest };
}
