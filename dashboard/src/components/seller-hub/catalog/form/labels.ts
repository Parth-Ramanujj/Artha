// English texts, shown through mt(). areaLabels.test.ts checks them against gu and hi.

/** The labels that GET products/fields and the versions send. draft.test.ts checks them against the API. */
export const FIELD_LABEL = [
  'SKU',
  'Product name',
  'Colour',
  'Size',
  'Pack size',
  'Brand',
  'Category',
  'MRP',
  'Selling price',
  'Cost price',
  'Stock (main warehouse)',
  'Low stock at',
  'EAN / GTIN',
  'HSN',
  'GST %',
  'Weight (g)',
  'Length (cm)',
  'Width (cm)',
  'Height (cm)',
  'Country of origin',
  'Material',
  'Care instructions',
  'Manufacturer',
  'Packer',
  'Importer',
  'FSSAI number',
  'Shelf life (days)',
  'Marketplace title',
  'Keywords',
  'Description',
  'Bullet points',
  'Size chart',
  'Video link',
];

export const FIELD_HELP_LABEL: Record<string, string> = {
  category: 'Your own group name, such as Kurtis',
  title: 'The name buyers see. Left empty, the product name is used.',
  bullets: 'One point on each line',
  keywords: 'Words buyers search for, with commas between them',
  hsn: '4 to 8 digits. It is on the bill of your supplier.',
  gstRate: 'The rate for this HSN, such as 5 or 18',
  weightG: 'With the packing',
  lengthCm: 'Of the packed parcel',
  manufacturer: 'Name and full address',
  packer: 'Name and full address',
  importer: 'Only for imported products: name and full address',
  fssaiNo: 'Only for food: 14 digits',
  shelfLifeDays: 'Only for food. It then needs an FSSAI number too.',
  sizeChart: 'One size on each line, such as M: chest 40, length 28',
  videoUrl: 'A link that starts with https://',
};

export const SECTION_LABEL = {
  basics: 'Name and texts for buyers',
  tax: 'Tax and shipping',
  other: 'Maker, food and care',
};

export const SECTION_HELP_LABEL: Record<keyof typeof SECTION_LABEL, string> = {
  basics: 'Marketplaces show these texts to buyers.',
  tax: 'Needed for the GST on the invoice and for the shipping charge.',
  other: 'The law and the marketplaces ask for many of these. Fill in what fits your product.',
};

/** Problems found before anything is sent. */
export const PROBLEM_LABEL = {
  number: 'Write only a number, such as 1180 or 99.50',
  sku: 'Write a SKU',
};

/** The labels in a version that are not a field; draft.test.ts checks them against the API. */
export const CHANGE_LABEL = [
  'Status',
  'Photos added',
  'Photos taken away',
  'Order of the photos',
  'What the photos show',
];

export const STATUS_LABEL: Record<string, string> = { active: 'In the catalog', archived: 'Archived' };

/** How a change was made. */
export const REASON_LABEL = {
  edit: 'Product window',
  grid: 'Sheet',
  import: 'File import',
  ai: 'Write with AI',
  photos: 'Photos',
  status: 'Archived or brought back',
  restore: 'Went back to an earlier state',
};
