import { BadRequestException, Injectable } from '@nestjs/common';
import { readTableFile, writeCsv, type Cell } from '../../../common/utils/workbook';
import {
  CATALOG_FIELDS,
  FIELD,
  guessColumns,
  parseField,
  priceProblem,
  type CatalogField,
  type FieldValues,
} from './catalog-fields';
import { SellerCatalogReader } from './seller-catalog-reader.service';
import {
  MAX_SKUS_OF_PRODUCT,
  SellerCatalogWriter,
  type ProductChange,
  type ProductDraft,
} from './seller-catalog-writer.service';
import { inMainWarehouse, SellerWarehousesService } from './seller-warehouses.service';

const MAX_ROWS = 20_000;

export interface UploadedTable {
  originalname: string;
  buffer: Buffer;
}

export interface RowError {
  /** As in the file, where the headings are usually row 1. */
  row: number;
  /** The heading; null: the whole row. */
  column: string | null;
  message: string;
}

interface Row {
  number: number;
  sku: string;
  product: FieldValues;
  own: FieldValues;
}

/** The rows of one product: one that exists, or a new one with this name. */
interface Group {
  productId: string | null;
  rows: Row[];
  /** A product-wide value, and the row that gave it. */
  values: FieldValues;
  from: Record<string, number>;
  failed: boolean;
}

/** The catalog as a spreadsheet: out, and back in. */
@Injectable()
export class SellerProductFilesService {
  constructor(
    private readonly catalog: SellerCatalogReader,
    private readonly writer: SellerCatalogWriter,
    private readonly warehouses: SellerWarehousesService,
  ) {}

  /** What is in the file, and which field each column seems to be. */
  async preview(file: UploadedTable) {
    const { rows } = await this.read(file);
    const [headings, ...body] = rows;
    return { headings, columns: guessColumns(headings), rows: body.slice(0, 5), total: body.length };
  }

  /**
   * Finds each product by its SKU and changes what the file says; an empty cell changes nothing. All rows of a
   * product are saved, or none. With `create`, SKUs that are not in the catalog become new products: rows with the
   * same product name are the sizes and colours of one.
   */
  async import(businessId: string, file: UploadedTable, columnsJson: string, create: boolean, by: string) {
    const { rows, numbers } = await this.read(file);
    const [headings, ...body] = rows;
    const columns = this.columns(columnsJson, headings.length);
    const heading = (key: string | null) => {
      const at = columns.findIndex(c => c?.key === key);
      return at < 0 ? null : headings[at];
    };
    const skuAt = columns.findIndex(c => c?.key === 'sku');
    const codeOf = (cells: string[]) => (cells[skuAt] ?? '').trim().replace(/\s+/g, ' '); // as parseField keeps it
    const known = await this.catalog.bySku(businessId, body.map(codeOf).filter(Boolean));

    const errors: RowError[] = [];
    const unknown: { row: number; sku: string }[] = [];
    const rowOfSku = new Map<string, number>();
    const groups = new Map<string, Group>();
    body.forEach((cells, i) => {
      const number = numbers[i + 1];
      const sku = codeOf(cells);
      const item = known.get(sku);
      if (!sku) {
        errors.push({ row: number, column: headings[skuAt], message: 'This row has no SKU' });
        return;
      }
      if (!item && !create) {
        unknown.push({ row: number, sku });
        return;
      }
      const row: Row = { number, sku, product: {}, own: {} };
      const wrong: RowError[] = [];
      columns.forEach((field, c) => {
        const cell = cells[c] ?? '';
        if (!field || (item && field.key === 'sku') || !cell.trim()) return;
        const parsed = parseField(field, cell, 'file');
        if (parsed.error !== undefined) wrong.push({ row: number, column: headings[c], message: parsed.error });
        else if (field.key === 'sku') row.sku = String(parsed.value);
        else (field.level === 'product' ? row.product : row.own)[field.key] = parsed.value;
      });
      const first = rowOfSku.get(row.sku);
      if (first) wrong.push({ row: number, column: headings[skuAt], message: `This SKU is also in row ${first}` });
      else rowOfSku.set(row.sku, number);

      const name = String(row.product.name ?? '');
      if (!item && !name && !wrong.some(w => w.column === heading('name')))
        wrong.push({ row: number, column: heading('name'), message: 'A new product needs a name' });
      const id = item ? item.product.id : `new ${name || number}`;
      let group = groups.get(id);
      if (!group)
        groups.set(
          id,
          (group = { productId: item?.product.id ?? null, rows: [], values: {}, from: {}, failed: false }),
        );
      group.rows.push(row);
      for (const [key, value] of Object.entries(row.product)) {
        // Only one of its rows may have been edited: a value that is as it was does not count against that one.
        if (item && value === (item.product as unknown as FieldValues)[key]) continue;
        if (key in group.from && group.values[key] !== value)
          wrong.push({
            row: number,
            column: heading(key),
            message: `This is one product with row ${group.from[key]}, but the values are different`,
          });
        else if (!(key in group.from)) {
          group.values[key] = value;
          group.from[key] = number;
        }
      }
      const problem = item ? null : priceProblem(row.own);
      if (problem) wrong.push({ row: number, column: heading('pricePaise'), message: problem });
      if (wrong.length) group.failed = true;
      errors.push(...wrong);
    });

    const drafts: ProductDraft[] = [];
    const changes: ProductChange[] = [];
    for (const group of groups.values()) {
      if (group.failed) continue;
      if (group.productId)
        changes.push({
          productId: group.productId,
          values: group.values,
          skus: group.rows.map(r => ({ id: known.get(r.sku)!.sku.id, values: r.own })),
        });
      else if (group.rows.length > MAX_SKUS_OF_PRODUCT)
        errors.push({
          row: group.rows[0].number,
          column: heading('name'),
          message: `More than ${MAX_SKUS_OF_PRODUCT} rows have this product name. Use different names`,
        });
      else drafts.push({ values: group.values, skus: group.rows.map(r => ({ sku: r.sku, values: r.own })) });
    }
    // New ones first: when there are too many, the whole file is refused before anything is changed.
    const created = drafts.length ? (await this.writer.create(businessId, drafts)).length : 0;
    const result = await this.writer.save(businessId, changes, 'import', by);
    const codeOfId = new Map([...known.values()].map(i => [i.sku.id, i.sku.sku]));
    for (const { productId, skuId, field, message } of result.errors)
      errors.push({
        row: rowOfSku.get(codeOfId.get(skuId ?? '') ?? '') ?? groups.get(productId)!.rows[0].number,
        column: heading(field),
        message,
      });
    return {
      rows: body.length,
      updated: result.saved,
      unchanged: result.unchanged,
      created,
      unknown,
      errors: errors.sort((a, b) => a.row - b.row),
    };
  }

  /** Every SKU that is not archived, with headings the import knows. */
  async export(businessId: string): Promise<Buffer> {
    const [items, elsewhere] = await Promise.all([this.catalog.all(businessId), this.warehouses.elsewhere(businessId)]);
    const value = (field: CatalogField, row: object): Cell => {
      const v = (row as Record<string, Cell>)[field.key];
      return field.type === 'money' && typeof v === 'number' ? v / 100 : v;
    };
    return writeCsv([
      CATALOG_FIELDS.map(f => f.label),
      ...items.map(({ sku, product }) =>
        CATALOG_FIELDS.map(f =>
          f.key === 'stock' ? inMainWarehouse(sku, elsewhere) : value(f, f.level === 'product' ? product : sku),
        ),
      ),
    ]);
  }

  private async read(file: UploadedTable) {
    const table = await readTableFile(file.originalname, file.buffer, MAX_ROWS + 1);
    if (table.notRead)
      throw new BadRequestException(`This file has more than ${MAX_ROWS.toLocaleString('en-IN')} rows. Split it.`);
    if (table.rows.length < 2) throw new BadRequestException('This file has no rows below the headings');
    return table;
  }

  private columns(json: string, count: number): (CatalogField | null)[] {
    let keys: unknown;
    try {
      keys = JSON.parse(json);
    } catch {
      keys = null;
    }
    if (!Array.isArray(keys) || keys.length !== count || keys.some(k => k !== null && !FIELD.has(k as string)))
      throw new BadRequestException('The columns do not belong to this file. Upload it again.');
    const used = keys.filter(k => k !== null) as string[];
    const twice = used.find((k, i) => used.indexOf(k) !== i);
    if (twice) throw new BadRequestException(`Two columns are set to "${FIELD.get(twice)!.label}". Choose one.`);
    if (!used.includes('sku')) throw new BadRequestException('Choose the column that has the SKU');
    return keys.map(k => FIELD.get(k as string) ?? null);
  }
}
