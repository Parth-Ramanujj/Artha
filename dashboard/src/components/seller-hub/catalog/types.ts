import type { CatalogField, FieldValue } from './form/types';

/** One SKU of GET products/rows, with the fields of its product. Money is in paise. */
export interface CatalogRow {
  /** Of the SKU. */
  id: string;
  productId: string;
  sku: string;
  name: string;
  photos: number;
  /** In the main warehouse. */
  stock: number;
  /** In all warehouses. */
  stockTotal: number;
  [field: string]: FieldValue;
}

export interface Column extends CatalogField {
  /** Digits after the point; left out: whole numbers only. */
  decimals?: number;
  readOnly?: boolean;
  width: number;
}

/** A cell that was changed and is not saved yet. */
export interface Edit {
  value: FieldValue;
  /** What was typed, when it cannot be read as the type of its column. */
  text?: string;
  error?: string;
}

/** The changed cells of one product, by cellId(). */
export type ProductEdits = Readonly<Record<string, Edit>>;
/** By product: a product is saved as a whole or not at all. */
export type Edits = ReadonlyMap<string, ProductEdits>;

export interface CellChange {
  productId: string;
  cell: string;
  /** undefined: as it is saved. */
  edit: Edit | undefined;
}

export interface ProductChange {
  productId: string;
  fields?: Record<string, FieldValue>;
  skus?: { id: string; fields: Record<string, FieldValue> }[];
}

export interface SaveError {
  productId: string;
  skuId: string | null;
  field: string | null;
  message: string;
}

export interface Filters {
  q: string;
  category: string;
  status: string;
  issue: string;
}

/** A name for the filters and the columns. */
export interface SavedView {
  name: string;
  filters: Filters;
  hidden: string[];
}
