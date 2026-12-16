/** A value a spreadsheet would run as a formula. Plain phone numbers ("+91 98…") start the same way but are safe. */
const isFormula = (v: string) => /^[=+\-@\t\r]/.test(v) && !/^[+-]?[\d\s()-]+$/.test(v);

/** The value as text a spreadsheet will not run: a formula gets a quote in front. */
export const plainCell = (value: string): string => (isFormula(value) ? `'${value}` : value);

/** One quoted CSV cell. Customers choose their own WhatsApp name, so formulas are turned into plain text. */
export function csvCell(value: string | null | undefined): string {
  if (!value) return '';
  return `"${plainCell(value).replace(/"/g, '""')}"`;
}

/** Undoes the quote csvCell puts in front of a formula, so an exported file imports back unchanged. */
export function readCsvCell(value: string): string {
  return value.startsWith("'") && isFormula(value.slice(1)) ? value.slice(1) : value;
}
