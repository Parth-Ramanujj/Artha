import { AbTestService } from './ab-test.service';

const complete = async (results: Record<string, { sent: number; delivered: number; replied: number }>) => {
  const test = { id: 't', businessId: 'b', status: 'running', results, winningVariantId: null };
  const service = new AbTestService({
    findOne: () => Promise.resolve(test),
    save: (t: unknown) => Promise.resolve(t),
  } as never);
  return (await service.complete('t', 'b')).winningVariantId;
};

describe('A/B test winner', () => {
  it('names no winner when nothing was sent', async () => {
    const none = { sent: 0, delivered: 0, replied: 0 };
    expect(await complete({ a: none, b: none })).toBeNull();
  });

  it('names the variant with the better reply rate', async () => {
    const results = { a: { sent: 10, delivered: 10, replied: 2 }, b: { sent: 10, delivered: 10, replied: 4 } };
    expect(await complete(results)).toBe('b');
  });
});
