// Jest maps archiver to a stub; the .xlsx writer of exceljs needs its own real one.
jest.mock('archiver', () => jest.requireActual<object>('../../../node_modules/exceljs/node_modules/archiver'));
import AdmZip from 'adm-zip';
import { assertSafeWorkbook, readTableFile, writeCsv, writeWorkbook } from './workbook';

const MB = 1024 * 1024;

describe('workbook', () => {
  const rows = [
    ['SKU', 'Name', 'Price', 'Note'],
    ['A-1', '=HYPERLINK("x")', 499, null],
    ['A-2', 'કુર્તી, "લાલ"', -5.5, '+1'],
  ];
  const asText = [
    ['SKU', 'Name', 'Price', 'Note'],
    ['A-1', '=HYPERLINK("x")', '499'],
    ['A-2', 'કુર્તી, "લાલ"', '-5.5', '+1'],
  ];

  it('reads back what it wrote, as .xlsx and as .csv', async () => {
    const xlsx = await readTableFile('a.xlsx', await writeWorkbook([{ name: 'All/Items', rows }]), 100);
    expect(xlsx).toEqual({ rows: asText, numbers: [1, 2, 3], notRead: 0 });
    const csv = await readTableFile('a.csv', writeCsv(rows), 100);
    expect(csv.rows.map(r => r.filter((c, i) => c || i < 3))).toEqual(asText);
  });

  it('writes a formula and a phone number as text, and a number as a number', () => {
    expect(writeCsv(rows).toString()).toContain(`"'=HYPERLINK(""x"")",499,`);
    expect(writeCsv(rows).toString()).toContain(`,-5.5,"'+1"`);
    const texts = ['+91 98765 43210', '-22-100', '@x', '\t1', '\r1', '-5.5'];
    expect(writeCsv([texts]).toString()).toBe(`\ufeff"'+91 98765 43210","'-22-100","'@x","'\t1","'\r1","-5.5"\r\n`);
  });

  it('reads a .csv in each way Excel saves one', async () => {
    const text = 'SKU,Name\r\nA,"Cotton \u2013 5\u00bd"\r\n';
    const windows = Buffer.from(text.replace('\u2013', '\x96'), 'latin1');
    const utf16 = Buffer.from(`\ufeff${text}`, 'utf16le');
    for (const file of [Buffer.from(text), Buffer.from(`\ufeff${text}`), windows, utf16])
      expect((await readTableFile('a.csv', file, 10)).rows).toEqual([
        ['SKU', 'Name'],
        ['A', 'Cotton \u2013 5\u00bd'],
      ]);
  });

  it('lets the server answer others while it writes a big workbook', async () => {
    const big = Array.from({ length: 5000 }, (_, r) => Array.from({ length: 40 }, (_, c) => `Text ${r} ${c}`));
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - last);
      last = performance.now();
    }, 5);
    const start = performance.now();
    const file = await writeWorkbook([{ name: 'x', rows: big }]).finally(() => clearInterval(beat));
    // Written in one go, it was blocked for two thirds of the time.
    expect(longest).toBeLessThan((performance.now() - start) / 2);
    expect((await readTableFile('x.xlsx', file, 1)).notRead).toBe(4999);
  }, 30_000);

  it('counts the rows it left out, and skips empty ones without losing the row number', async () => {
    const lines = [['h'], [''], ['1'], ['2'], ['3']];
    const expected = { rows: [['h'], ['1']], numbers: [1, 3], notRead: 2 };
    expect(await readTableFile('x.xlsx', await writeWorkbook([{ name: 'x', rows: lines }]), 2)).toEqual(expected);
    expect(await readTableFile('x.csv', writeCsv(lines), 2)).toEqual(expected);
  });

  it('uses the saved result of a formula and never the formula', async () => {
    const file = await writeWorkbook([{ name: 'x', rows: [['h'], [{ formula: '1+1', result: 2 } as never]] }]);
    expect((await readTableFile('x.xlsx', file, 10)).rows).toEqual([['h'], ['2']]);
  });

  it('refuses a small file that unpacks to more than the limit, one part or all together', async () => {
    const zip = new AdmZip();
    zip.addFile('xl/worksheets/sheet1.xml', Buffer.alloc(3 * MB));
    zip.addFile('xl/worksheets/sheet2.xml', Buffer.alloc(3 * MB));
    const file = zip.toBuffer();
    expect(file.length).toBeLessThan(MB);
    await expect(assertSafeWorkbook(file, { partBytes: 4 * MB, totalBytes: 7 * MB, message: 'big' })).resolves.toBe(
      undefined,
    );
    await expect(assertSafeWorkbook(file, { partBytes: 2 * MB, totalBytes: 7 * MB, message: 'big' })).rejects.toThrow(
      'big',
    );
    await expect(assertSafeWorkbook(file, { partBytes: 4 * MB, totalBytes: 5 * MB, message: 'big' })).rejects.toThrow(
      'big',
    );
  });

  it('refuses what is not a workbook', async () => {
    await expect(readTableFile('a.xlsx', Buffer.from('hello'), 10)).rejects.toThrow('not a readable .xlsx');
    await expect(readTableFile('a.pdf', Buffer.from('hello'), 10)).rejects.toThrow('.xlsx or .csv');
  });
});
