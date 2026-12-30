// English texts, shown through mt(). areaLabels.test.ts checks them against gu and hi. The fields: form/labels.ts.

/** What a SKU can lack: PRODUCT_ISSUES of the API. */
export const ISSUE_LABEL = {
  photo: 'No photo',
  price: 'No selling price',
  mrp: 'No MRP',
  cost: 'No cost price',
  hsn: 'No HSN',
  gst: 'No GST %',
  weight: 'No weight',
  ean: 'No EAN / GTIN',
  category: 'No category',
  fssai: 'Food without FSSAI number',
  stock: 'Little or no stock',
};
export type Issue = keyof typeof ISSUE_LABEL;

/** The columns that only the sheet has. */
export const SHEET_COLUMN_LABEL = {
  photos: 'Photos',
  stockTotal: 'Stock (all warehouses)',
};

/** Why a cell cannot be read. */
export const CELL_ERROR_LABEL = {
  empty: 'This cannot be empty',
  money: 'Write only an amount in rupees, such as 1180 or 1,180.50',
  number: 'Write only a number, such as 1180 or 99.50',
  whole: 'Write a whole number, without a point',
  different: 'The rows of this product have different values here. Write the right one.',
};
