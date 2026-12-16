import { csvCell, plainCell, readCsvCell } from './csv';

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
