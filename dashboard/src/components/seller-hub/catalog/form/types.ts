export type FieldValue = string | number | null;

/** One entry of GET products/fields. */
export interface CatalogField {
  key: string;
  level: 'product' | 'sku';
  label: string;
  type: 'text' | 'number' | 'money' | 'percent';
  /** The most characters of a text, otherwise the largest value. */
  max: number;
  required?: boolean;
  multiline?: boolean;
}

/** The other fields of a SKU and of a product are the ones GET products/fields names. Money is in paise. */
export interface FormSku {
  id: string;
  sku: string;
  /** In the main warehouse. */
  stock: number;
  stockTotal: number;
  [field: string]: FieldValue;
}
export interface FormProduct {
  id: string;
  name: string;
  status: 'active' | 'archived';
  skus: FormSku[];
  [field: string]: unknown;
}

export interface NewSku {
  sku: string;
  fields: Record<string, FieldValue>;
}
export interface CreateProduct {
  fields: Record<string, FieldValue>;
  skus: NewSku[];
}
export interface UpdateProduct {
  fields?: Record<string, FieldValue>;
  skus?: { id: string; fields: Record<string, FieldValue> }[];
  addSkus?: NewSku[];
  removeSkuIds?: string[];
}
/** What a refused save says about one field. */
export interface FieldError {
  sku: string | null;
  field: string | null;
  message: string;
}

export interface Version {
  id: string;
  reason: 'edit' | 'grid' | 'import' | 'ai' | 'photos' | 'status' | 'restore';
  changedBy: string | null;
  createdAt: string;
  changes: { field: string; label: string; sku: string | null; before: FieldValue; after: FieldValue }[];
}

export interface ImportPreview {
  headings: string[];
  columns: (string | null)[];
  rows: string[][];
  total: number;
}
export interface ImportResult {
  rows: number;
  /** Products, not rows. */
  updated: number;
  unchanged: number;
  created: number;
  unknown: { row: number; sku: string }[];
  errors: { row: number; column: string | null; message: string }[];
}
export interface CopyResult {
  copied: number;
  /** Products copied before that have another name, text or price now. */
  updated: number;
  photosComing: number;
  skipped: { sku: string; name: string; reason: string }[];
}
