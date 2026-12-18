import { BadRequestException } from '@nestjs/common';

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

/** Splits CSV text into rows, honouring quoted fields with commas, quotes and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false; // just after a quoted value: only a delimiter or the end of the row can follow
  const delimiter =
    (text.split('\n')[0].match(/;/g)?.length ?? 0) > (text.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else {
        field += c;
      }
    } else if (c === '"' && !closed && !field.trim()) {
      quoted = true; // only at the start of a value: the quote in 5" pipe is plain text
    } else if (c === delimiter) {
      row.push(field);
      field = '';
      closed = false;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      closed = false;
    } else {
      if (closed && c.trim())
        throw new BadRequestException(`Row ${rows.length + 1}: a quote (") is in the wrong place`);
      field += c;
    }
  }
  if (quoted) throw new BadRequestException(`Row ${rows.length + 1}: a quote (") is opened but never closed`);
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter(r => r.some(cell => cell.trim()));
}
