import { DEFAULT_LISTING_RULES } from '../seller-rules';
import { cleanDraft, cutAtWord, findBannedWords, plainText } from './clean';

const rules = { ...DEFAULT_LISTING_RULES, titleMax: 100 };
const shirt = {
  brand: 'Artha',
  facts: '{"brand":"Artha","material":"Cotton","sizes":"S, M, 32,34","weightGrams":500}',
};
const answer = {
  title: 'Artha Cotton Shirt for Men',
  bullets: ['Soft cotton', 'Weighs 500 g'],
  description: 'A cotton shirt by Artha.',
  keywords: ['shirt', 'cotton shirt', 'men shirt', 'casual shirt', 'summer shirt'],
  hsn: '6205',
  attributes: [
    { name: 'Fabric', value: 'Cotton' },
    { name: 'Sleeve length', value: '' },
  ],
};
const clean = (changes: object, r = rules) => cleanDraft({ ...answer, ...changes }, r, shirt);

describe('cleanDraft', () => {
  it('keeps a good draft as it is, and asks to check the HSN code', () => {
    expect(clean({})).toEqual({
      title: answer.title,
      bullets: answer.bullets,
      description: answer.description,
      keywords: answer.keywords,
      hsn: { code: '6205', verify: true },
      attributes: [
        { name: 'Fabric', value: 'Cotton' },
        { name: 'Sleeve length', value: null },
      ],
      bannedWords: [],
      warnings: ['Check the HSN code 6205 before you use it. A wrong code means the wrong GST.'],
    });
  });

  it('cuts title, bullets and description to the limits at a word, and says so', () => {
    const draft = clean({
      title: `Artha ${'shirt '.repeat(30)}`,
      bullets: ['soft '.repeat(60), ...'abcdef'],
      description: 'cotton '.repeat(400),
    });
    expect(draft.title).toBe(`Artha ${'shirt '.repeat(15)}`.trim());
    expect(draft.bullets).toHaveLength(5);
    expect(draft.bullets[0]).toBe('soft '.repeat(40).trim());
    expect(draft.description.length).toBeLessThanOrEqual(2000);
    expect(draft.description.endsWith('cotton')).toBe(true);
    expect(draft.warnings).toEqual(
      expect.arrayContaining([
        'The title was too long and was cut to 95 characters.',
        'Bullet points over 200 characters were cut. Read them again.',
        'Only 5 of 7 bullet points were kept.',
        'The description was too long and was cut to 1994 characters.',
      ]),
    );
  });

  it('never gives more than the catalog can hold, whatever the marketplace allows', () => {
    const draft = clean(
      {
        title: 'shirt '.repeat(60),
        description: 'cotton '.repeat(900),
        bullets: Array.from({ length: 12 }, (_, i) => `${i % 10}`.repeat(200)),
        keywords: Array.from({ length: 15 }, (_, i) => `${'k'.repeat(37)}${i}`),
      },
      { ...rules, titleMax: 250, descriptionMax: 10_000, bulletsMax: 12 },
    );
    expect(draft.title.length).toBeLessThanOrEqual(200);
    expect(draft.description.length).toBeLessThanOrEqual(2000);
    expect(draft.bullets.join('|').length).toBeLessThanOrEqual(1500);
    expect(draft.keywords.join(', ').length).toBeLessThanOrEqual(500);
  });

  it('gives 5 to 15 keywords: small letters, each once, at most 40 characters, split at commas', () => {
    expect(clean({ keywords: ['Shirt, Cotton Shirt', 'SHIRT', 'x'.repeat(41), ' '] })).toMatchObject({
      keywords: ['shirt', 'cotton shirt'],
      warnings: expect.arrayContaining(['Only 2 keywords. Add some, 5 to 15 is good.']) as string[],
    });
    expect(clean({ keywords: Array.from({ length: 30 }, (_, i) => `word ${i}`) }).keywords).toHaveLength(15);
  });

  it.each([
    ['6205', '6205'],
    ['6109.10.00', '61091000'],
    [61091000, '61091000'],
    ['620', null],
    ['620520001', null],
    ['HSN 6205', null],
    ['', null],
    [null, null],
  ])('HSN %p → %p', (given, code) => {
    expect(clean({ hsn: given }).hsn).toEqual(code && { code, verify: true });
  });

  it('takes out HTML and markdown, and the "|" that separates bullets in the catalog', () => {
    const draft = clean({
      title: '**Artha** Shirt &amp; Tie <script>alert(1)</script>',
      bullets: ['- <b>Soft</b> | light', '1. `Cotton`'],
      description: '## About\n<p>Soft&nbsp;cotton</p><p>See [our site](https://x.test)</p>\n* *Easy* care',
    });
    expect(draft.title).toBe('Artha Shirt & Tie alert(1)');
    expect(draft.bullets).toEqual(['Soft, light', 'Cotton']);
    expect(draft.description).toBe('About\nSoft cotton\nSee our site\n\nEasy care');
  });

  it('writes Hindi and Gujarati digits as 0-9 and leaves the script alone', () => {
    expect(plainText('वज़न ५०० g')).toBe('वज़न 500 g');
    expect(plainText('વજન ૫૦૦ g, 5*3*2 cm')).toBe('વજન 500 g, 5*3*2 cm');
  });

  it('points at numbers the product does not have, and at a brand written another way', () => {
    const { warnings } = clean({
      title: 'अर्था कमीज़ 32,34',
      bullets: ['100% cotton, 1,000 washes', 'Weighs 500 g'],
      description: 'Soft.',
    });
    expect(warnings).toContain('Not in your product details: 100, 1,000. Check these numbers.');
    expect(warnings).toContain('The brand Artha is not in the draft as you write it.');
  });

  it('flags the words a marketplace does not allow', () => {
    const draft = clean({ title: 'Best cotton shirt by Artha', description: 'Free\nshipping. 100% Original.' });
    expect(draft.bannedWords).toEqual(['best', 'free shipping', '100% original']);
    expect(draft.warnings).toContain('This marketplace does not allow: best, free shipping, 100% original.');
    expect(clean({ bullets: ['Tax free', 'Shipping box'] }).bannedWords).toEqual([]);
  });

  it.each([null, 'text', [], {}, { title: ' <b></b> ' }])('refuses an answer without a title: %p', bad => {
    expect(() => cleanDraft(bad, rules, shirt)).toThrow('no title');
  });
  it('survives fields of the wrong kind', () => {
    expect(
      clean({ bullets: 'one', description: {}, keywords: null, attributes: ['x', null, { value: 'y' }] }),
    ).toMatchObject({ bullets: [], description: '', keywords: [], attributes: [] });
  });
});

describe('findBannedWords', () => {
  it('matches whole words only', () => {
    const words = DEFAULT_LISTING_RULES.bannedWords;
    expect(findBannedWords('Best cotton shirt', words)).toEqual(['best']);
    expect(findBannedWords('Bestseller shirt', words)).toEqual([]);
    expect(findBannedWords('સારું', ['સાર'])).toEqual([]); // a vowel sign belongs to the word
    expect(findBannedWords('a+b (c)', ['a+b', '(c)', ' '])).toEqual(['a+b', '(c)']);
  });
});

describe('cutAtWord', () => {
  it('ends after a whole word, without a loose comma, and cuts one endless word', () => {
    expect(cutAtWord('red, blue, green', 11)).toBe('red, blue');
    expect(cutAtWord('red blue', 8)).toBe('red blue');
    expect(cutAtWord('abcdefgh', 4)).toBe('abcd');
    expect(cutAtWord('abc😀', 4)).toBe('abc');
  });
});
