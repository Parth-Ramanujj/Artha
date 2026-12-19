import { AiService } from './ai.service';

describe('knowledge search', () => {
  const search = (docs: Array<{ title: string; content: string }>, question: string) =>
    new AiService(
      {} as never,
      { find: () => Promise.resolve(docs.map((d, i) => ({ id: String(i), ...d }))) } as never,
      {} as never,
      {} as never,
      {} as never,
    ).retrieveRelevantKnowledge('biz', question);

  const delivery = { title: 'Delivery', content: 'Delivery takes 3 days to Surat' };

  it('finds a fact anywhere in a long document, within the same prompt size', async () => {
    const filler = 'General shop information about our opening hours. '.repeat(4000);
    const doc = { title: 'Price list', content: `${filler}WARRANTY: the Zephyr blender has 7 years.${filler}` };
    const found = await search([doc], 'What is the warranty of the Zephyr blender?');
    expect(found).toContain('7 years');
    expect(found).toContain('[Price list]');
    expect(found.length).toBeLessThan(6500);
  });

  it.each(['Surat?', 'delivery', 'Are deliveries free?', '(surat)'])('matches %s', async question => {
    expect(await search([delivery], question)).toContain('3 days');
  });

  it('matches Gujarati words with their vowel signs', async () => {
    const doc = { title: 'ડિલિવરી', content: 'સુરતમાં ડિલિવરી 3 દિવસમાં થાય છે' };
    expect(await search([doc], 'ડિલિવરી ક્યારે થશે?')).toContain('3 દિવસમાં');
  });

  it('keeps a short document whole, so an answer next to the matching part is not lost', async () => {
    const doc = {
      title: 'Returns',
      content: `Refund rules.${' Keep the bill.'.repeat(90)}\nMoney comes back in 9 days.`,
    };
    expect(await search([doc], 'refund')).toContain('9 days');
  });

  it('prefers the part with the rare word over parts with common words', async () => {
    const docs = Array.from({ length: 20 }, (_, i) => ({
      title: `Page ${i}`,
      content: `what is the cost of item ${i}`,
    }));
    const found = await search(
      [...docs, { title: 'Z', content: 'Zephyr: 999 rupees' }],
      'what is the cost of the zephyr',
    );
    expect(found.startsWith('[Z]')).toBe(true);
  });

  it('returns nothing when nothing matches', async () => {
    expect(await search([delivery], 'mutual fund')).toBe('');
    expect(await search([], 'delivery')).toBe('');
  });
});
