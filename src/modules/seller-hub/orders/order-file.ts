import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { csvText, readTableFile, type TableFile } from '../../../common/utils/workbook';
import type { OrderStatus, SettlementLine } from '../entities/seller-order.entity';
import type { IncomingOrder } from './incoming-order';
import { indianDay } from './order-rules';

export const MAX_FILE_ROWS = 20_000;
/** Some marketplaces write a few lines about the report above the headings. */
const TITLE_ROWS = 20;
const MAX_ERRORS = 100;
const MAX_QTY = 100_000;
/** The largest number the database keeps in an amount: about ₹2.1 crore. */
export const MAX_PAISE = 2_147_483_647;

/** The headings marketplaces use, as `plain` leaves them. The first one that is in the file wins. */
const ORDER_HEADINGS = {
  orderId: [
    'amazonorderid',
    'orderid',
    'suborderno',
    'suborderid',
    'subordernumber',
    'orderno',
    'ordernumber',
    'order',
  ],
  sku: ['sku', 'sellersku', 'sellerskuid', 'sellerskucode', 'skuid', 'skucode', 'merchantsku', 'suppliersku', 'msku'],
  name: ['productname', 'producttitle', 'itemname', 'product', 'title', 'itemdescription', 'productdescription'],
  qty: [
    'quantity',
    'qty',
    'quantitypurchased',
    'quantityordered',
    'orderedquantity',
    'itemquantity',
    'units',
    'pieces',
  ],
  price: [
    'priceperpiece',
    'priceperunit',
    'unitprice',
    'sellingpriceperitem',
    'sellingprice',
    'itemsellingprice',
    'itemprice',
    'price',
    'rate',
    'supplierdiscountedpriceinclgstandcommission',
    'supplierdiscountedpriceinclgstandcommision',
  ],
  lineTotal: ['linetotal', 'lineamount', 'itemtotal', 'totalprice', 'total', 'amount'],
  status: ['orderstatus', 'status', 'itemstatus', 'orderitemstatus', 'orderstate', 'reasonforcreditentry'],
  orderedAt: [
    'orderdate',
    'purchasedate',
    'orderedon',
    'ordereddate',
    'orderedat',
    'orderdatetime',
    'createdat',
    'date',
  ],
  dispatchBy: ['dispatchbydate', 'dispatchby', 'shipby', 'shipbydate', 'latestshipdate', 'tobedispatchedby'],
  buyerName: ['buyername', 'customername', 'recipientname', 'shiptoname', 'shippingname', 'consigneename'],
  buyerState: ['buyerstate', 'customerstate', 'shipstate', 'shippingstate', 'shiptostate', 'deliverystate', 'state'],
  buyerPincode: [
    'pincode',
    'buyerpincode',
    'customerpincode',
    'shippostalcode',
    'shippingpincode',
    'shippingzip',
    'deliverypincode',
    'postalcode',
    'zipcode',
    'zip',
  ],
  awb: ['awb', 'awbno', 'awbnumber', 'trackingid', 'trackingnumber', 'trackingno', 'shipmenttrackingid'],
  courier: ['courier', 'couriername', 'courierpartner', 'logisticspartner', 'deliverypartner', 'carrier'],
} as const;

const SETTLEMENT_HEADINGS = {
  orderId: ORDER_HEADINGS.orderId,
  amount: [
    'settlementamount',
    'netsettlementamount',
    'finalsettlementamount',
    'settlementvalue',
    'banksettlementvalue',
    'banksettlementvaluers',
    'netpayable',
    'netamount',
    'payoutamount',
    'payout',
    'amountpaid',
    'paidamount',
    'total',
    'amount',
  ],
  ref: [
    'utr',
    'utrno',
    'utrnumber',
    'neftid',
    'paymentid',
    'settlementid',
    'settlementrefno',
    'transactionid',
    'bankreferenceno',
    'paymentreference',
    'referenceno',
    'reference',
  ],
  on: ['paymentdate', 'settlementdate', 'payoutdate', 'posteddate', 'postingdate', 'depositdate', 'datetime', 'date'],
  type: ['transactiontype', 'type', 'amounttype', 'feetype', 'description', 'remarks'],
} as const;

export type OrderField = keyof typeof ORDER_HEADINGS;
export type SettlementField = keyof typeof SETTLEMENT_HEADINGS;
/** Field → position of its column in the file, from 0. */
export type Columns<F extends string> = Partial<Record<F, number>>;

const plain = (heading: string) => heading.toLowerCase().replace(/[^a-z0-9]/g, '');

function guess<F extends string>(headings: string[], known: Record<F, readonly string[]>): Columns<F> {
  const names = headings.map(plain);
  const used = new Set<number>();
  const columns: Columns<F> = {};
  for (const field of Object.keys(known) as F[]) {
    for (const alias of known[field]) {
      const at = names.findIndex((name, i) => name === alias && !used.has(i));
      if (at < 0) continue;
      columns[field] = at;
      used.add(at);
      break;
    }
  }
  return columns;
}

export function guessOrderColumns(headings: string[]): Columns<OrderField> {
  const columns = guess(headings, ORDER_HEADINGS);
  // Amazon's reports give the price of all pieces in "item-price".
  if (columns.price !== undefined && headings[columns.price].trim() === 'item-price') {
    columns.lineTotal = columns.price;
    delete columns.price;
  }
  return columns;
}

export const guessSettlementColumns = (headings: string[]) => guess(headings, SETTLEMENT_HEADINGS);

export interface SellerFile {
  headings: string[];
  rows: string[][];
  /** For each of `rows`, its number in the file, from 1. */
  numbers: number[];
  /** An .xlsx file: a date in it has no time zone, although its text ends in Z. */
  excel: boolean;
}

/** Amazon's .txt reports have a tab between the values, and no quotes. */
function isTabbed(name: string, data: Buffer): boolean {
  const first = data.subarray(0, Math.max(0, data.indexOf('\n')));
  return /\.(txt|tsv|csv)$/i.test(name) && first.includes('\t') && !first.includes(',');
}

function tabbed(data: Buffer): TableFile {
  const lines = csvText(data)
    .split(/\r?\n/)
    .flatMap((line, i) => (line.trim() ? [{ row: line.split('\t'), number: i + 1 }] : []));
  return { rows: lines.map(l => l.row), numbers: lines.map(l => l.number), notRead: 0 };
}

/** `guessColumns` finds the row with the headings. */
export async function readSellerFile(
  name: string,
  data: Buffer,
  guessColumns: (headings: string[]) => Columns<string>,
): Promise<SellerFile> {
  const max = MAX_FILE_ROWS + TITLE_ROWS;
  const { rows, numbers, notRead } = isTabbed(name, data) ? tabbed(data) : await readTableFile(name, data, max);
  const top = Math.max(
    0,
    rows.slice(0, TITLE_ROWS).findIndex(r => {
      const found = guessColumns(r);
      return found.orderId !== undefined && Object.keys(found).length > 1;
    }),
  );
  const file = {
    headings: (rows[top] ?? []).map(h => h.trim()),
    rows: rows.slice(top + 1),
    numbers: numbers.slice(top + 1),
  };
  if (!file.rows.length) throw new BadRequestException('This file has no rows under its headings.');
  // Not the first 20,000: an order at the cut would lose its other rows.
  if (notRead || file.rows.length > MAX_FILE_ROWS)
    throw new BadRequestException('This file has more than 20,000 rows. Split it, and keep each order in one part.');
  return { ...file, excel: /\.xlsx$/i.test(name) };
}

const INDIA_MINUTES = 330;
const TIME =
  /[T ,]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*([ap]m)?\s*(?:(Z|UTC|GMT|IST)|(?:UTC|GMT)?([+-])(\d{2}):?(\d{2}))?$/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function dayParts(text: string): [year: number, month: number, day: number] | null {
  const year = (y: string) => Number(y.length === 2 ? `20${y}` : y);
  const month = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(text);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(text);
  if (m) return [year(m[3]), Number(m[2]), Number(m[1])];
  m = /^(\d{1,2})[- ]([a-z]{3,9})[- ,]+(\d{4}|\d{2})$/i.exec(text);
  if (m) return [year(m[3]), month(m[2]), Number(m[1])];
  m = /^([a-z]{3,9}) (\d{1,2}),? (\d{4})$/i.exec(text);
  return m && [year(m[3]), month(m[1]), Number(m[2])];
}

/** The day comes before the month, and a time without a zone is Indian. null: not a date. */
export function parseDate(value: string, { excel = false, endOfDay = false } = {}): Date | null {
  let text = value.trim();
  if (excel) text = text.replace(/^(\d{4}-\d\d-\d\d)(T\d\d:\d\d:\d\d)\.\d{3}Z$/, '$1$2').replace(/T00:00:00$/, '');
  // A cell Excel does not show as a date: days since 30-12-1899.
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const days = Number(text) - 25_569;
    if (days < 10_957) return null; // before the year 2000: another number
    return new Date(Math.round(days * 86_400) * 1000 - INDIA_MINUTES * 60_000);
  }
  const time = TIME.exec(text);
  const parts = dayParts(time ? text.slice(0, time.index) : text);
  if (!parts) return null;
  const [year, month, day] = parts;
  const midnight = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || midnight.getUTCMonth() !== month - 1 || midnight.getUTCDate() !== day) return null;
  if (!time) return new Date(midnight.getTime() + ((endOfDay ? 24 * 60 - 1 : 0) - INDIA_MINUTES) * 60_000);
  const [, hh, mm, ss, half, zone, sign, zoneHours, zoneMinutes] = time;
  let hour = Number(hh);
  if (half) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (half.toLowerCase() === 'pm' ? 12 : 0);
  }
  if (hour > 23 || Number(mm) > 59 || Number(ss ?? 0) > 59) return null;
  const offset = sign
    ? (sign === '-' ? -1 : 1) * (Number(zoneHours) * 60 + Number(zoneMinutes))
    : zone && zone.toUpperCase() !== 'IST'
      ? 0
      : INDIA_MINUTES;
  return new Date(midnight.getTime() + (hour * 60 + Number(mm) - offset) * 60_000 + Number(ss ?? 0) * 1000);
}

/** "₹1,234.50", "Rs. 1234.5", "-12" and "(12.00)" in paise; null: not an amount. */
export function parseMoney(value: string): number | null {
  const text = value.replace(/₹|rs\.?|inr|[,\s]/gi, '');
  const minus = /^\((.+)\)$/.exec(text);
  const number = minus ? minus[1] : text;
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(number)) return null;
  const paise = Math.round(Number(number) * 100) * (minus ? -1 : 1);
  return Math.abs(paise) <= MAX_PAISE ? paise || 0 : null;
}

/** "4.07123E+17": the last digits are gone, so two orders can look like one. */
const isShortened = (text: string) => /^\d(\.\d+)?E\+\d+$/i.test(text);
const SHORTENED = 'Excel shortened this order number. Make the column text and save the file again';

/** The words of Amazon, Flipkart and Meesho, in small letters with one space between them. */
const STATUS_WORDS: Record<OrderStatus, string[]> = {
  new: ['new', 'pending', 'unshipped', 'approved', 'created', 'placed', 'order placed', 'hold', 'on hold'],
  accepted: ['accepted', 'confirmed', 'acknowledged', 'processing', 'packing in progress'],
  packed: [
    'packed',
    'ready to ship',
    'ready to dispatch',
    'ready for dispatch',
    'partially shipped',
    'partiallyshipped',
  ],
  shipped: [
    'shipped',
    'dispatched',
    'pickup complete',
    'picked up',
    'in transit',
    'out for delivery',
    'shipped picked up',
    'shipped in transit',
    'shipped out for delivery',
  ],
  delivered: ['delivered', 'completed', 'shipped delivered to buyer'],
  cancelled: ['cancelled', 'canceled', 'cancelled by buyer', 'cancelled by seller', 'cancelled by customer'],
  returned: ['returned', 'return', 'customer return', 'return complete', 'return completed', 'return delivered'],
  rto: [
    'returned to origin',
    'return to origin',
    'shipped returned to seller',
    'shipped returning to seller',
    'shipped rejected by buyer',
  ],
};
const STATUS_OF = new Map(
  (Object.keys(STATUS_WORDS) as OrderStatus[]).flatMap(s => STATUS_WORDS[s].map(word => [word, s] as const)),
);

/** null: words we do not know. "RTO initiated", "RTO_COMPLETE" and the like are all an RTO. */
export function statusOf(raw: string): OrderStatus | null {
  const words = raw
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim();
  return STATUS_OF.get(words) ?? (/^rto( |$)/.test(words) ? 'rto' : null);
}

export interface RowErrors {
  /** In plain sentences, the first 100. */
  errors: string[];
  errorCount: number;
}

/** A SKU line; without a price the catalog price is used. */
type FileItem = Omit<IncomingOrder['items'][number], 'pricePaise'> & { pricePaise: number | null };
export type FileOrder = Omit<IncomingOrder, 'items'> & { items: FileItem[] };

/** The least advanced status of the lines: an order is delivered only when all of it is. */
const ADVANCE: OrderStatus[] = ['new', 'accepted', 'packed', 'shipped', 'delivered', 'returned', 'rto'];

/** One order for all rows with its number. A bad row leaves the whole order out: half an order cannot be completed later. */
export function ordersFromRows(
  file: SellerFile,
  columns: Columns<OrderField>,
  now = new Date(),
): RowErrors & { orders: FileOrder[] } {
  const errors: string[] = [];
  let errorCount = 0;
  const bad = new Set<string>();
  const groups = new Map<string, { order: FileOrder; lines: { item: FileItem; status: OrderStatus | null }[] }>();

  for (const [i, row] of file.rows.entries()) {
    const cell = (field: OrderField, max: number) =>
      columns[field] === undefined ? '' : (row[columns[field]] ?? '').trim().slice(0, max);
    const orderId = cell('orderId', 81);
    const fail = (problem: string) => {
      errorCount++;
      if (errors.length < MAX_ERRORS)
        errors.push(`Row ${file.numbers[i]}${orderId ? ` (order ${orderId.slice(0, 80)})` : ''}: ${problem}`);
      if (orderId) bad.add(orderId);
    };
    if (!orderId) {
      fail('the order number is missing');
      continue;
    }
    if (orderId.length > 80 || isShortened(orderId)) {
      fail(orderId.length > 80 ? 'the order number is longer than 80 characters' : SHORTENED);
      continue;
    }
    const sku = cell('sku', 81);
    if (!sku || sku.length > 80) {
      fail(sku ? 'the SKU is longer than 80 characters' : 'the SKU is missing');
      continue;
    }

    const rawStatus = cell('status', 60) || null;
    const status = rawStatus ? statusOf(rawStatus) : null;
    const qtyText = cell('qty', 20);
    const qty = qtyText ? Number(qtyText.replace(/,/g, '')) : 1;
    // Amazon writes 0 pieces for a cancelled line.
    if (!Number.isInteger(qty) || qty < (status === 'cancelled' ? 0 : 1) || qty > MAX_QTY) {
      fail(`"${qtyText}" is not a number of pieces`);
      continue;
    }
    const [priceText, totalText] = [cell('price', 40), cell('lineTotal', 40)];
    const amount = priceText || totalText ? parseMoney(priceText || totalText) : null;
    if ((priceText || totalText) && (amount === null || amount < 0)) {
      fail(`"${priceText || totalText}" is not a price`);
      continue;
    }
    const pricePaise = amount === null || priceText ? amount : Math.round(amount / (qty || 1));
    if ((pricePaise ?? 0) * qty > MAX_PAISE) {
      fail('the amount is too large');
      continue;
    }
    const orderedText = cell('orderedAt', 60);
    const orderedAt = orderedText ? parseDate(orderedText, { excel: file.excel }) : now;
    const byText = cell('dispatchBy', 60);
    const dispatchBy = byText ? parseDate(byText, { excel: file.excel, endOfDay: true }) : null;
    if (!orderedAt || (byText && !dispatchBy)) {
      fail(`"${orderedAt ? byText : orderedText}" is not a date. Write it like 30-12-2026`);
      continue;
    }
    if (orderedAt.getTime() > now.getTime() + 86_400_000) {
      fail(`the order date ${orderedText} is in the future`);
      continue;
    }

    const line = { item: { sku, name: cell('name', 200) || null, qty, pricePaise }, status };
    const awb = cell('awb', 60);
    const known = groups.get(orderId);
    if (known) {
      known.lines.push(line);
      continue;
    }
    groups.set(orderId, {
      lines: [line],
      order: {
        orderId,
        status: null,
        rawStatus,
        orderedAt,
        dispatchBy,
        buyerName: cell('buyerName', 100) || null,
        buyerState: cell('buyerState', 60) || null,
        buyerPincode: cell('buyerPincode', 10) || null,
        awb: awb && !isShortened(awb) ? awb : null,
        courier: cell('courier', 60) || null,
        items: [],
      },
    });
  }

  const orders: FileOrder[] = [];
  for (const { order, lines } of groups.values()) {
    if (bad.has(order.orderId)) continue;
    // A line the buyer cancelled is not sold; the others go on.
    const sold = lines.filter(l => l.status !== 'cancelled');
    const known = sold.flatMap(l => (l.status ? [l.status] : []));
    order.status = sold.length ? (ADVANCE.find(s => known.includes(s)) ?? null) : 'cancelled';
    order.items = (sold.length ? sold : lines).map(l => l.item);
    if (order.items.reduce((sum, i) => sum + (i.pricePaise ?? 0) * i.qty, 0) > MAX_PAISE) {
      errorCount++;
      if (errors.length < MAX_ERRORS) errors.push(`Order ${order.orderId}: the amount is too large`);
      continue;
    }
    orders.push(order);
  }
  return { orders, errors, errorCount };
}

/**
 * What was paid for each order. Rows of one payment for one order count as one line, with the payment id as `ref`. A
 * row without an id, or with one Excel shortened, gets one from what is in it, so the same file read twice gives the
 * same lines.
 */
export function settlementsFromRows(
  file: SellerFile,
  columns: Columns<SettlementField>,
): RowErrors & { orders: Map<string, SettlementLine[]>; rowsWithoutOrder: number } {
  const errors: string[] = [];
  let errorCount = 0;
  let rowsWithoutOrder = 0;
  const seen = new Map<string, number>();
  const bad = new Set<string>();
  const orders = new Map<string, Map<string, SettlementLine>>();
  for (const [i, row] of file.rows.entries()) {
    const cell = (field: SettlementField, max: number) =>
      columns[field] === undefined ? '' : (row[columns[field]] ?? '').trim().slice(0, max);
    const orderId = cell('orderId', 80);
    if (!orderId) {
      rowsWithoutOrder++; // fees of the account, the transfer itself
      continue;
    }
    const [amountText, dateText] = [cell('amount', 40), cell('on', 60)];
    if (!amountText) continue; // not paid yet
    const paise = parseMoney(amountText);
    const at = dateText ? parseDate(dateText, { excel: file.excel }) : null;
    if (paise === null || (dateText && !at) || isShortened(orderId)) {
      errorCount++;
      bad.add(orderId); // a part of the money would look like a short payment
      const problem = isShortened(orderId)
        ? SHORTENED
        : paise === null
          ? `"${amountText}" is not an amount`
          : `"${dateText}" is not a date`;
      if (errors.length < MAX_ERRORS) errors.push(`Row ${file.numbers[i]} (order ${orderId}): ${problem}`);
      continue;
    }
    const on = at && indianDay(at);
    let ref = cell('ref', 80);
    if (!ref || isShortened(ref)) {
      const same = JSON.stringify([orderId, on, paise, cell('type', 100)]);
      const nth = (seen.get(same) ?? 0) + 1;
      seen.set(same, nth);
      ref = `row-${createHash('sha256').update(`${same}#${nth}`).digest('hex').slice(0, 20)}`;
    }
    const lines = orders.get(orderId) ?? new Map<string, SettlementLine>();
    orders.set(orderId, lines);
    const line = lines.get(ref);
    lines.set(ref, { ref, paise: (line?.paise ?? 0) + paise, on: on ?? line?.on ?? null });
  }
  return {
    orders: new Map([...orders].filter(([id]) => !bad.has(id)).map(([id, lines]) => [id, [...lines.values()]])),
    rowsWithoutOrder,
    errors,
    errorCount,
  };
}
