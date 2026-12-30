/** GST code, name, two-letter codes, other well-known spellings. */
const STATES: [code: string, name: string, short: string[], other?: string[]][] = [
  ['01', 'Jammu and Kashmir', ['JK']],
  ['02', 'Himachal Pradesh', ['HP']],
  ['03', 'Punjab', ['PB']],
  ['04', 'Chandigarh', ['CH']],
  ['05', 'Uttarakhand', ['UK', 'UT', 'UA'], ['Uttaranchal']],
  ['06', 'Haryana', ['HR']],
  ['07', 'Delhi', ['DL'], ['New Delhi', 'NCT of Delhi', 'Delhi NCT', 'National Capital Territory of Delhi']],
  ['08', 'Rajasthan', ['RJ']],
  ['09', 'Uttar Pradesh', ['UP']],
  ['10', 'Bihar', ['BR']],
  ['11', 'Sikkim', ['SK']],
  ['12', 'Arunachal Pradesh', ['AR']],
  ['13', 'Nagaland', ['NL']],
  ['14', 'Manipur', ['MN']],
  ['15', 'Mizoram', ['MZ']],
  ['16', 'Tripura', ['TR']],
  ['17', 'Meghalaya', ['ML']],
  ['18', 'Assam', ['AS']],
  ['19', 'West Bengal', ['WB']],
  ['20', 'Jharkhand', ['JH']],
  ['21', 'Odisha', ['OD', 'OR'], ['Orissa']],
  ['22', 'Chhattisgarh', ['CG', 'CT'], ['Chattisgarh', 'Chhatisgarh']],
  ['23', 'Madhya Pradesh', ['MP']],
  ['24', 'Gujarat', ['GJ'], ['Gujrat']],
  [
    '26',
    'Dadra and Nagar Haveli and Daman and Diu',
    ['DH', 'DN', 'DD'],
    ['Dadra and Nagar Haveli', 'Daman and Diu', 'Dadra and Nagar Haveli and Daman Diu'],
  ],
  ['27', 'Maharashtra', ['MH']],
  ['29', 'Karnataka', ['KA']],
  ['30', 'Goa', ['GA']],
  ['31', 'Lakshadweep', ['LD']],
  ['32', 'Kerala', ['KL']],
  ['33', 'Tamil Nadu', ['TN']],
  ['34', 'Puducherry', ['PY'], ['Pondicherry']],
  ['35', 'Andaman and Nicobar Islands', ['AN'], ['Andaman and Nicobar']],
  ['36', 'Telangana', ['TS', 'TG'], ['Telengana']],
  ['37', 'Andhra Pradesh', ['AP']],
  ['38', 'Ladakh', ['LA']],
];

export interface IndianState {
  /** The first two digits of a GSTIN of this state. */
  code: string;
  name: string;
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z]/g, '');

const byText = new Map<string, IndianState>();
const byCode = new Map<string, IndianState>();
for (const [code, name, short, other] of STATES) {
  const state = { code, name };
  byCode.set(code, state);
  for (const text of [name, ...(other ?? []), ...short, ...short.map(s => `IN-${s}`)]) byText.set(plain(text), state);
}
// GSTINs from before the states were joined and divided.
byCode.set('25', byCode.get('26')!);
byCode.set('28', byCode.get('37')!);

/** "Gujarat", "GUJARAT", "GJ", "IN-GJ" and "24-Gujarat" are the same state; null: not an Indian state. */
export const stateOf = (text: string | null | undefined): IndianState | null => byText.get(plain(text ?? '')) ?? null;

export const stateOfGstin = (gstin: string | null | undefined): IndianState | null =>
  byCode.get((gstin ?? '').slice(0, 2)) ?? null;
