import { GoogleBusinessService } from './google-business.service';
import type { GbpReview } from './entities/google-business.entity';

function setup() {
  const rows = [5, 5, 1, 2].map((stars, i) => ({
    id: `id${i}`,
    stars,
    status: 'pending_review',
    draft: 'Thank you!',
    reviewName: `review${i}`,
  })) as GbpReview[];
  const published: string[] = [];
  const reviews = {
    find: ({ where }: { where: { id?: { value: string[] } } }) =>
      Promise.resolve(rows.filter(r => !where.id || where.id.value.includes(r.id))),
    save: (r: GbpReview) => Promise.resolve(r),
  };
  const service = new GoogleBusinessService(
    { findOne: () => Promise.resolve({ businessId: 'b', integrationId: 'i' }) } as never,
    reviews as never,
    {
      gbpReply: (_i: unknown, name: string) => {
        if (name === 'review1') return Promise.reject(new Error('quota'));
        published.push(name);
        return Promise.resolve();
      },
    } as never,
    { findOne: () => Promise.resolve({ type: 'google_business' }) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { service, published };
}

describe('review requests', () => {
  it('skips a customer who opted out', async () => {
    const sent: string[] = [];
    const location = { name: 'l', title: 'Shop', reviewUrl: 'https://g.page/r/x' };
    const service = new GoogleBusinessService(
      {
        findOne: () => Promise.resolve({ businessId: 'b', locations: [location], reviewRequestTemplate: '' }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { sendText: (_s: string, m: { chatId: string }) => Promise.resolve(sent.push(m.chatId)) } as never,
      {} as never,
      { isOptedOut: (_b: string, _s: string, id: string) => Promise.resolve(id === '919999999991@c.us') } as never,
    );
    const contacts = [{ phone: '919999999991' }, { phone: '919999999992' }];
    jest.useFakeTimers(); // no real gap between two requests
    const request = service.requestReviews('b', { sessionId: 's', contacts });
    await jest.advanceTimersByTimeAsync(5000).finally(() => jest.useRealTimers());
    const res = await request;
    expect(sent).toEqual(['919999999992@c.us']);
    expect(res).toEqual({ sent: 1, failed: [{ phone: '919999999991', error: 'Contact opted out (DND)' }] });
  });
});

describe('publish all review replies', () => {
  it('publishes only the replies the person saw, and reports failures', async () => {
    const { service, published } = setup();
    expect(await service.publishAll('b', 'user', ['id0', 'id1'])).toEqual({ published: 1, failed: 1 });
    expect(published).toEqual(['review0']); // not the 1 and 2-star replies hidden by the filter
  });

  it('publishes nothing for an empty list', async () => {
    const { service, published } = setup();
    expect(await service.publishAll('b', 'user', [])).toEqual({ published: 0, failed: 0 });
    expect(published).toEqual([]);
  });
});
