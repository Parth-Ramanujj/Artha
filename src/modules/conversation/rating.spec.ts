import { parseRating } from './rating';

describe('parseRating', () => {
  it.each([
    ['5', 5, null],
    [' 5 ', 5, null],
    ['5️⃣', 5, null],
    ['5/5', 5, null],
    ['5.', 5, null],
    ['5!!', 5, null],
    ['5 Great service!', 5, 'Great service!'],
    ['2, nobody called me', 2, 'nobody called me'],
    ['3 - ok', 3, 'ok'],
    ['1\nslow reply', 1, 'slow reply'],
  ])('reads %j', (text, rating, comment) => expect(parseRating(text)).toEqual({ rating, comment }));

  it.each(['0', '6', '10', '4.5', '5/10', '50 rs', '1-2 days', '1 - 2', '5star', 'thanks 5', '', null, undefined])(
    'does not read %j as a rating',
    text => expect(parseRating(text)).toBeNull(),
  );

  it('cuts a very long comment', () => expect(parseRating(`4 ${'x'.repeat(5000)}`)?.comment).toHaveLength(2000));
});
