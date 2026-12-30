import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import { fillOwnFile, readHeadings } from './own-file';

const TEXT = { SKU: 'SKU*', TITLE: 'Product Name\n(Mandatory)', EAN: 'EAN' };

/** Like a marketplace's file: help, an example, the sheet to fill in, and a hidden sheet with the drop-down lists. */
async function template(change: (book: ExcelJS.Workbook) => void = () => undefined): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Help').addRows([['How to fill in this file'], ['Title', 'The name of the product']]);
  book.addWorksheet('Example').addRows([[], ['SKU*', TEXT.TITLE, 'MRP', 'EAN'], ['ABC', 'A mug', 299, '1']]);
  const sheet = book.addWorksheet('Fill this');
  sheet.addRow(['Product details']);
  sheet.addRow([TEXT.SKU, TEXT.TITLE, 'MRP', TEXT.EAN, 'Size & fit', 'Total']);
  sheet.addRow(['Your own code', 'At most 100 letters']);
  sheet.mergeCells('A1:D1');
  sheet.getCell('C4').numFmt = '0.00';
  sheet.getCell('F4').value = { formula: 'C4*2', result: undefined };
  sheet.getCell('E4').dataValidation = { type: 'list', formulae: ['Lists!$A$1:$A$2'] };
  sheet.getCell('A9').value = '';
  book.addWorksheet('Lists', { state: 'hidden' }).addRows([['SKU', 'Title', 'MRP', 'EAN', 'HSN'], ['S'], ['M']]);
  change(book);
  return Buffer.from(await book.xlsx.writeBuffer());
}
async function open(file: Buffer): Promise<ExcelJS.Workbook> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(file as unknown as ArrayBuffer);
  return book;
}
const mapping = (names: string[], sheetName: string | null = 'Fill this', required = false) => ({
  columns: names.map(name => ({ name, required })),
  sheetName,
  headerRow: 2,
});
/** Changes the XML of one part of a workbook. */
function edit(file: Buffer, path: string, change: (xml: string) => string): Buffer {
  const zip = new AdmZip(file);
  zip.updateFile(path, Buffer.from(change(zip.readAsText(path))));
  return zip.toBuffer();
}

describe('readHeadings', () => {
  it('finds the row with the most known headings, on any sheet a person sees', async () => {
    const file = await template(book => book.removeWorksheet('Example'));
    expect(await readHeadings('meesho.xlsx', file)).toEqual({
      sheetName: 'Fill this',
      headerRow: 2,
      headings: [TEXT.SKU, TEXT.TITLE, 'MRP', 'EAN', 'Size & fit', 'Total'],
    });
  });

  it('reads a .csv too', async () => {
    const csv = Buffer.from('Upload sheet\r\n"SKU ID","Selling Price (INR)",Colour\r\n');
    expect(await readHeadings('f.csv', csv)).toEqual({
      sheetName: null,
      headerRow: 2,
      headings: ['SKU ID', 'Selling Price (INR)', 'Colour'],
    });
  });

  it('refuses a file without headings, another kind of file, and a broken one', async () => {
    const letter = await template(book => ['Example', 'Fill this', 'Help'].forEach(n => book.removeWorksheet(n)));
    await expect(readHeadings('a.xlsx', letter)).rejects.toThrow('No heading such as SKU');
    await expect(readHeadings('a.xls', letter)).rejects.toThrow('Save an old .xls file as .xlsx first');
    await expect(readHeadings('a.xlsx', Buffer.from('not a zip'))).rejects.toThrow('not a readable .xlsx file');
    const cut = edit(await template(), 'xl/worksheets/sheet1.xml', xml => xml.replace('</row>', ''));
    await expect(readHeadings('a.xlsx', cut.subarray(0, -30))).rejects.toThrow('not a readable .xlsx file');
  });

  it('refuses a workbook that unpacks to more than 64 MB', async () => {
    const bomb = new AdmZip(await template());
    bomb.addFile('xl/worksheets/sheet9.xml', Buffer.alloc(65 * 1024 * 1024, ' '));
    const file = bomb.toBuffer();
    expect(file.length).toBeLessThan(1024 * 1024);
    await expect(readHeadings('a.xlsx', file)).rejects.toThrow('too large when unpacked (64 MB');
  });

  it('is not stopped by a file that is made to be slow', async () => {
    const slow = edit(await template(), 'xl/worksheets/sheet3.xml', xml =>
      xml.replace('</sheetData>', '<row '.repeat(1e6)),
    );
    const start = performance.now();
    await readHeadings('a.xlsx', slow).catch(() => undefined);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('fillOwnFile', () => {
  const rows = [
    ['=1+1', 'Shirt & <tie> "M"', 499, '0890'],
    ['B-2', 'કૉટન શર્ટ 😀', 1299.5, null],
  ];

  it('writes under the headings and what is there already, and keeps everything else', async () => {
    const filled = await fillOwnFile('m.xlsx', await template(), mapping([TEXT.SKU, TEXT.TITLE, 'MRP', 'EAN']), rows);
    const book = await open(filled);
    const sheet = book.getWorksheet('Fill this')!;
    expect(sheet.getRow(3).getCell(1).value).toBe('Your own code');
    expect([4, 5].map(r => [1, 2, 3, 4].map(c => sheet.getRow(r).getCell(c).value))).toEqual([rows[0], rows[1]]);
    expect(sheet.getCell('C4').numFmt).toBe('0.00');
    expect(sheet.getCell('F4').formula).toBe('C4*2');
    expect(sheet.getCell('E4').dataValidation).toMatchObject({ type: 'list', formulae: ['Lists!$A$1:$A$2'] });
    expect(sheet.getCell('B1').master.address).toBe('A1');
    expect(book.worksheets.map(s => [s.name, s.state])).toEqual([
      ['Help', 'visible'],
      ['Example', 'visible'],
      ['Fill this', 'visible'],
      ['Lists', 'hidden'],
    ]);
    expect(book.getWorksheet('Example')!.getCell('A3').value).toBe('ABC');
  });

  it('finds the headings again when they moved, whatever the order, spaces and capitals', async () => {
    const moved = await template(book => {
      book.removeWorksheet('Example');
      book.getWorksheet('Fill this')!.spliceRows(1, 0, ['Version 2']);
    });
    const filled = await fillOwnFile('m.xlsx', moved, mapping(['ean', 'Not there', 'sku*'], null), [['1', 'x', 'A']]);
    const sheet = (await open(filled)).getWorksheet('Fill this')!;
    expect(['A5', 'D5', 'B5'].map(a => sheet.getCell(a).value)).toEqual(['A', '1', null]);
  });

  it('writes a heading that is there twice in its own order', async () => {
    const twice = await template(book => {
      book.getWorksheet('Fill this')!.getCell('G2').value = 'EAN';
    });
    const filled = await fillOwnFile('m.xlsx', twice, mapping(['EAN', 'SKU*', 'EAN']), [['1', 'A', '2']]);
    const sheet = (await open(filled)).getWorksheet('Fill this')!;
    expect(['D4', 'G4'].map(a => sheet.getCell(a).value)).toEqual(['1', '2']);
  });

  it('never writes over a formula of the file', async () => {
    const filled = await fillOwnFile('m.xlsx', await template(), mapping(['SKU*', 'Total']), [['A', 5]]);
    expect((await open(filled)).getWorksheet('Fill this')!.getCell('F4').formula).toBe('C4*2');
  });

  it('refuses a file of another kind of product', async () => {
    const file = await template();
    await expect(fillOwnFile('m.xlsx', file, mapping(['Nothing', 'Of this']), rows)).rejects.toThrow(
      'These headings are not in the file: "Nothing", "Of this"',
    );
    await expect(fillOwnFile('m.xlsx', file, mapping(['SKU*', 'Neck type'], null, true), rows)).rejects.toThrow(
      'These headings are not in the file: "Neck type"',
    );
  });

  it('says that a file is damaged when a cell far below the headings has no place', async () => {
    const file = await template(book => (book.getWorksheet('Fill this')!.getCell('A30').value = 'x'));
    const damaged = edit(file, 'xl/worksheets/sheet3.xml', xml => xml.replace('r="A30"', 'r="30"'));
    await expect(fillOwnFile('m.xlsx', damaged, mapping(['SKU*']), rows)).rejects.toThrow('not a readable .xlsx');
  });

  it('keeps the macros of an .xlsm file, and reads names with a prefix', async () => {
    let file = await template(book => book.removeWorksheet('Example'));
    const zip = new AdmZip(file);
    zip.addFile('xl/vbaProject.bin', Buffer.from('macro'));
    file = edit(zip.toBuffer(), 'xl/worksheets/sheet3.xml', xml =>
      xml.replace(/<(\/?)([a-zA-Z])/g, '<$1x:$2').replace('xmlns=', 'xmlns:x='),
    );
    const filled = await fillOwnFile('m.xlsm', file, mapping(['SKU*']), [['A']]);
    expect(new AdmZip(filled).readAsText('xl/vbaProject.bin')).toBe('macro');
    expect(new AdmZip(filled).readAsText('xl/worksheets/sheet3.xml')).toContain('<x:t xml:space="preserve">A</x:t>');
  });

  it('writes 10,000 rows in a few seconds', async () => {
    const many = Array.from({ length: 10_000 }, (_, i) => [`SKU-${i}`, 'Cotton shirt', 499, '8901234567890']);
    const file = await template();
    const start = performance.now();
    const filled = await fillOwnFile('m.xlsx', file, mapping([TEXT.SKU, TEXT.TITLE, 'MRP', 'EAN']), many);
    expect(performance.now() - start).toBeLessThan(4000);
    expect((await open(filled)).getWorksheet('Fill this')!.getCell('A10003').value).toBe('SKU-9999');
  });
});
