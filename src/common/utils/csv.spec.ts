import { csvCell, parseCsv, plainCell, readCsvCell } from './csv';

describe('csvCell', () => {
  it.each(['=HYPERLINK("http://x","Click")', '+1+cmd|calc', '-2+3+A1', '@SUM(A1)', '\t=1'])('disarms %s', v => {
    expect(csvCell(v).startsWith(`"'`)).toBe(true);
    expect(readCsvCell(`'${v}`)).toBe(v);
  });

  it.each(['+919800000001', '+91 98000-00001', '-5', 'Ravi', "O'Brien", "'quoted'"])('leaves %s alone', v => {
    expect(csvCell(v)).toBe(`"${v}"`);
    expect(readCsvCell(v)).toBe(v);
  });

  it('doubles quotes and leaves an empty value empty', () => {
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell(null)).toBe('');
  });
});

it('plainCell stops a formula but leaves phone numbers alone', () => {
  expect(plainCell('=IMPORTXML("https://evil.example")')).toBe('\'=IMPORTXML("https://evil.example")');
  expect(plainCell('+91 98765 43210')).toBe('+91 98765 43210');
});

it('parseCsv keeps commas, quotes and line breaks inside quotes, and a lone quote as text', () => {
  expect(parseCsv('a,"b ""q"", c\r\nd"\r\n5" pipe,x')).toEqual([
    ['a', 'b "q", c\r\nd'],
    ['5" pipe', 'x'],
  ]);
});

it('parseCsv refuses a quote that is never closed instead of merging the rows after it', () => {
  expect(() => parseCsv('phone,name\n911,"Ravi\n912,Asha\n913,Meena')).toThrow('never closed');
  expect(() => parseCsv('phone,name\n911,"Ravi,x\n912,Asha,y\n913,"Meena, K",z')).toThrow('wrong place');
  expect(parseCsv('a,b\n"1" ,""')).toEqual([
    ['a', 'b'],
    ['1 ', ''],
  ]);
});
