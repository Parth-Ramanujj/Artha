import ExcelJS from 'exceljs';
import {
  guessOrderColumns,
  guessSettlementColumns,
  ordersFromRows,
  parseDate,
  parseMoney,
  readSellerFile,
  settlementsFromRows,
  statusOf,
} from './order-file';

const now = new Date('2026-12-30T12:00:00+05:30');
const csv = (...lines: string[]) => Buffer.from(lines.join('\n'));
const orders = async (name: string, data: Buffer) => {
  const file = await readSellerFile(name, data, guessOrderColumns);
  return ordersFromRows(file, guessOrderColumns(file.headings), now);
};
const settlements = async (data: Buffer) => {
  const file = await readSellerFile('paid.csv', data, guessSettlementColumns);
  return settlementsFromRows(file, guessSettlementColumns(file.headings));
};

describe('dates, money and status words of marketplace files', () => {
  it.each([
    ['2026-12-30T04:30:00Z', '2026-12-30T04:30:00.000Z'],
    ['2026-12-30T10:00:00+05:30', '2026-12-30T04:30:00.000Z'],
    ['2026-12-30T04:30:00+0000', '2026-12-30T04:30:00.000Z'],
    ['2026-12-30 10:00:00', '2026-12-30T04:30:00.000Z'],
    ['30-12-2026', '2026-12-29T18:30:00.000Z'],
    ['30/12/2026 10:00', '2026-12-30T04:30:00.000Z'],
    ['05/06/2026', '2026-06-04T18:30:00.000Z'],
    ['30 Dec 2026', '2026-12-29T18:30:00.000Z'],
    ['30-Dec-26 10:00 am', '2026-12-30T04:30:00.000Z'],
    ['Dec 30, 2026 10:00:00', '2026-12-30T04:30:00.000Z'],
    ['30 Dec 2026 4:30:00 am UTC', '2026-12-30T04:30:00.000Z'],
    ['30 Dec 2026 12:05 AM GMT+05:30', '2026-12-29T18:35:00.000Z'],
    ['46386.4166666667', '2026-12-30T04:30:00.000Z'], // 30-12-2026 10:00 as Excel counts it
  ])('%s', (text, iso) => expect(parseDate(text)?.toISOString()).toBe(iso));

  it.each(['31-02-2026', '12/30/2026', '30 Foo 2026', '2026-12-30 25:00', 'yesterday', '30-12-1026', '12345', ''])(
    'refuses "%s"',
    text => expect(parseDate(text)).toBeNull(),
  );

  it('reads a date cell of Excel as Indian time, and a last day up to its end', () => {
    expect(parseDate('2026-12-30T10:00:00.000Z', { excel: true })?.toISOString()).toBe('2026-12-30T04:30:00.000Z');
    expect(parseDate('30-12-2026', { endOfDay: true })?.toISOString()).toBe('2026-12-30T18:29:00.000Z');
    expect(parseDate('2026-12-30T00:00:00.000Z', { excel: true, endOfDay: true })?.toISOString()).toBe(
      '2026-12-30T18:29:00.000Z',
    );
  });

  it('reads amounts with ₹, commas and brackets', () => {
    expect(['₹1,23,456.50', 'Rs. 499', '19.99', '-12.5', '(12.50)', '.5', 'INR 0'].map(parseMoney)).toEqual([
      12_345_650, 49_900, 1999, -1250, -1250, 50, 0,
    ]);
    expect(['', 'free', '1.2.3', '12abc', '99999999999'].map(parseMoney)).toEqual([null, null, null, null, null]);
  });

  it('knows the words of Amazon, Flipkart and Meesho, and leaves unknown ones open', () => {
    const words = {
      Unshipped: 'new',
      'Shipped - Delivered to Buyer': 'delivered',
      'Shipped - Returned to Seller': 'rto',
      Cancelled: 'cancelled',
      APPROVED: 'new',
      READY_TO_DISPATCH: 'packed',
      PICKUP_COMPLETE: 'shipped',
      DELIVERED: 'delivered',
      READY_TO_SHIP: 'packed',
      RTO_COMPLETE: 'rto',
      'RTO Initiated': 'rto',
      RETURN_REQUESTED: null,
      'Not delivered': null,
    };
    expect(Object.fromEntries(Object.keys(words).map(w => [w, statusOf(w)]))).toEqual(words);
  });
});

describe('order files', () => {
  it('puts the rows of one order together, and leaves out a line the buyer cancelled', async () => {
    const { orders: found, errorCount } = await orders(
      'flipkart.csv',
      csv(
        'Order Id,SKU,Quantity,Selling Price Per Item,Order State,Ordered On,Customer State,Pincode,Tracking ID',
        'OD1,SHIRT-M,2,"₹1,180",DELIVERED,29/12/2026 18:00,Gujarat,380 001,FMPP1',
        'OD2,MUG,1,100,APPROVED,29/12/2026 18:00,Goa,403001,',
        'OD1,MUG,1,100,SHIPPED,29/12/2026 18:00,Gujarat,380 001,FMPP1',
        'OD1,CAP,1,50,CANCELLED,29/12/2026 18:00,Gujarat,380 001,FMPP1',
        'OD3,CAP,0,,CANCELLED,29/12/2026 18:00,,,',
      ),
    );
    expect(errorCount).toBe(0);
    expect(found.map(o => [o.orderId, o.status, o.items.map(i => [i.sku, i.qty, i.pricePaise])])).toEqual([
      [
        'OD1',
        'shipped',
        [
          ['SHIRT-M', 2, 118_000],
          ['MUG', 1, 10_000],
        ],
      ],
      ['OD2', 'new', [['MUG', 1, 10_000]]],
      ['OD3', 'cancelled', [['CAP', 0, null]]],
    ]);
    expect(found[0]).toMatchObject({ rawStatus: 'DELIVERED', awb: 'FMPP1', buyerState: 'Gujarat' });
    expect(found[0].orderedAt.toISOString()).toBe('2026-12-29T12:30:00.000Z');
  });

  it("reads Amazon's report with tabs, where item-price is for all pieces, and headings below a title", async () => {
    const amazon = await orders(
      'unshipped.txt',
      csv(
        'amazon-order-id\tpurchase-date\torder-status\tsku\tproduct-name\tquantity\titem-price\tship-state',
        '403-1\t2026-12-29T04:30:00+00:00\tUnshipped\tSHIRT\t5" pipe, blue\t3\t300.00\tMAHARASHTRA',
      ),
    );
    expect(amazon.orders[0]).toMatchObject({
      orderId: '403-1',
      status: 'new',
      items: [{ sku: 'SHIRT', name: '5" pipe, blue', qty: 3, pricePaise: 10_000 }],
    });
    const titled = await orders(
      'report.csv',
      csv('Orders of December', '"All, amounts in INR"', 'Order No,SKU', 'A1,MUG'),
    );
    expect(titled.orders).toMatchObject([
      { orderId: 'A1', status: null, items: [{ sku: 'MUG', qty: 1, pricePaise: null }] },
    ]);
  });

  it('leaves out a whole order when one of its rows is wrong, and says which row and why', async () => {
    const {
      orders: found,
      errors,
      errorCount,
    } = await orders(
      'orders.csv',
      csv(
        'Order ID,SKU,Qty,Price,Order Date',
        'A1,SHIRT,1,100,30-12-2026',
        'A1,MUG,one,100,30-12-2026',
        'A2,,1,100,30-12-2026',
        ',MUG,1,100,30-12-2026',
        'A3,MUG,1,cheap,30-12-2026',
        'A4,MUG,1,100,12/30/2026',
        'A5,MUG,1,100,30-12-2062',
        '4.07123E+17,MUG,1,100,30-12-2026',
        'A6,MUG,1,100,30-12-2026',
      ),
    );
    expect(found.map(o => o.orderId)).toEqual(['A6']);
    expect(errorCount).toBe(7);
    expect(errors).toEqual([
      'Row 3 (order A1): "one" is not a number of pieces',
      'Row 4 (order A2): the SKU is missing',
      'Row 5: the order number is missing',
      'Row 6 (order A3): "cheap" is not a price',
      'Row 7 (order A4): "12/30/2026" is not a date. Write it like 30-12-2026',
      'Row 8 (order A5): the order date 30-12-2062 is in the future',
      'Row 9 (order 4.07123E+17): Excel shortened this order number. Make the column text and save the file again',
    ]);
  });

  it('names the row as it is in the file, also below empty rows and in a file with tabs', async () => {
    const lines = ['Order ID,SKU,Price', 'A1,MUG,1', '', '', 'A2,MUG,cheap'];
    const errors = async (name: string, rows: string[]) => (await orders(name, csv(...rows))).errors;
    expect(await errors('a.csv', lines)).toEqual(['Row 5 (order A2): "cheap" is not a price']);
    const tabs = lines.map(l => l.replaceAll(',', '\t'));
    expect(await errors('a.txt', tabs)).toEqual(['Row 5 (order A2): "cheap" is not a price']);
  });

  it('caps long texts, and reads 20,000 rows but refuses more', async () => {
    const long = await orders(
      'a.csv',
      csv('Order ID,SKU,Status,Customer Name', `A1,MUG,${'x'.repeat(90)},${'n'.repeat(300)}`),
    );
    expect([long.orders[0].rawStatus?.length, long.orders[0].buyerName?.length]).toEqual([60, 100]);
    const rows = Array.from({ length: 20_000 }, (_, i) => `A${i},MUG,1,100,30-12-2026`);
    const head = 'Order ID,SKU,Qty,Price,Order Date';
    expect((await orders('a.csv', csv(head, ...rows))).orders).toHaveLength(20_000);
    await expect(orders('a.csv', csv(head, ...rows, 'B1,MUG,1,100,30-12-2026'))).rejects.toThrow(
      'more than 20,000 rows',
    );
    await expect(orders('a.csv', csv(head))).rejects.toThrow('no rows');
  });

  it('reads an Excel file with real dates and numbers', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Orders');
    sheet.addRows([
      ['Order ID', 'SKU', 'Qty', 'Price', 'Order Date', 'AWB'],
      ['A1', 12345, 2, 99.5, new Date('2026-12-29T10:00:00Z'), 123456789012],
    ]);
    sheet.getCell('E2').numFmt = 'dd-mm-yyyy hh:mm';
    const data = Buffer.from(await book.xlsx.writeBuffer());
    const { orders: found } = await orders('a.xlsx', data);
    expect(found).toMatchObject([
      { orderId: 'A1', awb: '123456789012', items: [{ sku: '12345', qty: 2, pricePaise: 9950 }] },
    ]);
    expect(found[0].orderedAt.toISOString()).toBe('2026-12-29T04:30:00.000Z'); // 10:00 in India
    await expect(readSellerFile('a.pdf', data, guessOrderColumns)).rejects.toThrow('.xlsx or .csv');
  });
});

describe('payment files', () => {
  it('sums the rows of one payment for one order, and skips rows without an order', async () => {
    const { orders: paid, rowsWithoutOrder } = await settlements(
      csv(
        'Order ID,Type,Amount,UTR,Payment Date',
        'A1,Principal,"1,180.00",UTR1,29-12-2026',
        'A1,Commission,(178.00),UTR1,29-12-2026',
        'A1,Late part,10,UTR2,30-12-2026',
        ',Advertising,-500,UTR1,29-12-2026',
      ),
    );
    expect(Object.fromEntries(paid)).toEqual({
      A1: [
        { ref: 'UTR1', paise: 100_200, on: '2026-12-29' },
        { ref: 'UTR2', paise: 1000, on: '2026-12-30' },
      ],
    });
    expect(rowsWithoutOrder).toBe(1);
  });

  it('gives rows without a payment id the same reference each time, and two equal rows two references', async () => {
    const file = csv(
      'Order ID,Type,Amount,Date',
      'A1,Fee,-5,29-12-2026',
      'A1,Fee,-5,29-12-2026',
      'A2,Fee,-5,29-12-2026',
    );
    const refs = async () => [...(await settlements(file)).orders.values()].flat().map(l => l.ref);
    const first = await refs();
    expect(new Set(first).size).toBe(3);
    expect(await refs()).toEqual(first);
  });

  it('leaves out an order with an unreadable amount: a part of the money would look like a short payment', async () => {
    const { orders: paid, errors } = await settlements(csv('Order ID,Amount', 'A1,1180', 'A1,abc', 'A2,100'));
    expect([...paid.keys()]).toEqual(['A2']);
    expect(errors).toEqual(['Row 3 (order A1): "abc" is not an amount']);
  });
});
