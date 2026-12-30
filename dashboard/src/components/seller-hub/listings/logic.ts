import { paiseOf, rupeesText } from '../money.ts';
import type { ListingRow, ListingStatus, Mapping, MappingColumn, SaveListing, SaveMapping } from './types';

/** The window of one SKU, as typed. */
export interface ListingForm {
  title: string;
  /** Rupees. */
  price: string;
  status: ListingStatus;
  reason: string;
  channelListingId: string;
}

export const listingForm = (row: ListingRow): ListingForm => ({
  title: row.ownTitle ?? '',
  price: rupeesText(row.ownPricePaise),
  status: row.state === 'ready' || row.state === 'problems' ? 'draft' : row.state,
  reason: row.reason ?? '',
  channelListingId: row.channelListingId ?? '',
});

/** What is wrong with a typed price: not an amount, or above the MRP. Empty is fine: the catalog price. */
export function priceError(price: string, mrpPaise: number | null): 'amount' | 'mrp' | null {
  const paise = paiseOf(price);
  if (paise === null) return null;
  if (!paise) return 'amount'; // NaN, and 0
  return mrpPaise !== null && paise > mrpPaise ? 'mrp' : null;
}

const answerOf = (form: ListingForm) => ({
  status: form.status,
  reason: form.status === 'rejected' ? form.reason.trim() || null : null,
});

/** Only what was changed: a status sent again would also start its "sent on" date again. */
export function listingChanges(before: ListingForm, form: ListingForm): SaveListing {
  const text = (value: string) => value.trim() || null;
  const [was, is] = [answerOf(before), answerOf(form)];
  return {
    ...(text(form.title) !== text(before.title) && { title: text(form.title) }),
    ...(paiseOf(form.price) !== paiseOf(before.price) && { pricePaise: paiseOf(form.price) }),
    ...((was.status !== is.status || was.reason !== is.reason) && is), // the server reads a reason only with its status
    ...(text(form.channelListingId) !== text(before.channelListingId) && {
      channelListingId: text(form.channelListingId),
    }),
  };
}

/** One column of the upload file, as typed. */
export interface ColumnForm extends Omit<MappingColumn, 'fixed' | 'values'> {
  /** For React only. */
  id: number;
  fixed: string;
  words: [own: string, theirs: string][];
}

export interface MappingForm {
  categories: { own: string; theirs: string }[];
  columns: ColumnForm[];
  sheetName: string | null;
  headerRow: number | null;
}

let lastId = 0;
export const columnForm = ({ fixed, values, ...column }: MappingColumn): ColumnForm => ({
  ...column,
  id: ++lastId,
  fixed: fixed ?? '',
  words: Object.entries(values),
});
export const newColumn = (name = '', field: string | null = null) =>
  columnForm({ name, field, fixed: null, required: false, values: {} });

/** The id of the field with the heading of a column. */
export const headingId = (id: number) => `sh-listings-column-${id}`;

const plain = (text: string) => text.trim().toLowerCase();

/** The categories of the catalog, those without the marketplace's name first; capitals make no difference there. */
export function mappingForm(mapping: Mapping): MappingForm {
  const saved = new Map(Object.entries(mapping.categories).map(([own, theirs]) => [plain(own), { own, theirs }]));
  const categories = new Map(
    mapping.ownCategories.map(own => [plain(own), { own, theirs: saved.get(plain(own))?.theirs ?? '' }]),
  );
  for (const [key, pair] of saved) if (!categories.has(key)) categories.set(key, pair);
  return {
    categories: [...categories.values()].sort((a, b) => Number(!!a.theirs) - Number(!!b.theirs)),
    columns: mapping.columns.map(columnForm),
    sheetName: mapping.sheetName,
    headerRow: mapping.headerRow,
  };
}

export const mappingBody = (form: MappingForm): SaveMapping => ({
  categories: Object.fromEntries(form.categories.filter(c => c.theirs.trim()).map(c => [c.own, c.theirs.trim()])),
  columns: form.columns.map(({ name, field, fixed, required, words }) => ({
    name: name.trim(),
    field,
    fixed: fixed.trim() || null,
    required,
    values: Object.fromEntries(
      words.map(([own, theirs]) => [own.trim(), theirs.trim()]).filter(([own, theirs]) => own && theirs),
    ),
  })),
  sheetName: form.sheetName,
  headerRow: form.headerRow,
});

/** The first column that cannot be saved: without a heading, or with two changes for the same word. */
export function columnProblem(columns: ColumnForm[]): { column: ColumnForm; word?: string } | null {
  for (const column of columns) {
    if (!column.name.trim()) return { column };
    const words = column.words.map(([own]) => plain(own)).filter(Boolean);
    const word = words.find((w, n) => words.indexOf(w) !== n);
    if (word) return { column, word };
  }
  return null;
}

/** Must be filled in, and nothing goes in it: this keeps every SKU out of the file. */
export const emptyRequired = (columns: ColumnForm[]) => columns.filter(c => c.required && !c.field && !c.fixed.trim());
