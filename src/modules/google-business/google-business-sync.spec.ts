import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import type { ApiKey } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { Business } from '../business/entities/business.entity';
import { CampaignService } from '../campaign/campaign.service';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Session } from '../session/entities/session.entity';
import { GbpConfig, GbpReview } from './entities/google-business.entity';
import { GoogleBusinessController } from './google-business.controller';
import { GoogleBusinessService } from './google-business.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const SHOP = {
  name: 'accounts/1/locations/1',
  title: 'Shop',
  address: '',
  reviewUrl: 'https://g.page/r/x',
  mapsUrl: '',
};
const [P1, P2, P3] = ['919999999991', '919999999992', '919999999993'];
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

interface GoogleReview {
  name: string;
  starRating: string;
  comment: string;
  createTime: string;
  updateTime: string;
  reviewer: { displayName: string };
  reviewReply?: { comment: string; updateTime: string };
}

/** Real service, controller, ownership and opt-out checks; Google, the AI and WhatsApp are fakes. */
describe('Google reviews', () => {
  let ds: DataSource;
  let gbp: GoogleBusinessController;
  let service: GoogleBusinessService;
  let me: ApiKey;
  let other: ApiKey;
  let myNumber: string;
  let theirNumber: string;
  /** What Google holds now, newest first. */
  let google: GoogleReview[];
  let replies: Array<[string, string]>;
  let sends: Array<{ sessionId: string; chatId: string; text: string }>;
  let api: { gbpReviews: jest.Mock; gbpReply: jest.Mock; gbpDeleteReply: jest.Mock; gbpCreatePost: jest.Mock };
  let ai: { complete: jest.Mock };

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['Date', 'nextTick', 'setImmediate', 'queueMicrotask'] });
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Business, ContactConsent, Conversation, GbpConfig, GbpReview, Session],
      synchronize: true,
    });
    await ds.initialize();
    const businesses = new BusinessService(
      ds.getRepository(Business),
      {} as never,
      {} as never,
      ds.getRepository(Session),
    );
    await businesses.getOrCreateDefaultBusiness();
    const setUp = async (name: string) => {
      const { id: businessId } = await businesses.create({ name });
      const { id: sessionId } = await ds.getRepository(Session).save({ name: `${name}-number`, businessId });
      return { key: { businessId, name, allowedSessions: null } as unknown as ApiKey, sessionId };
    };
    ({ key: me, sessionId: myNumber } = await setUp('Mine'));
    ({ key: other, sessionId: theirNumber } = await setUp('Theirs'));

    google = [];
    replies = [];
    sends = [];
    const find = (name: string) => {
      const review = google.find(r => r.name === name);
      if (!review) throw new Error('Requested entity was not found');
      return review;
    };
    api = {
      gbpReviews: jest.fn(() => Promise.resolve({ reviews: google, averageRating: 4.5, totalReviewCount: 9 })),
      // eslint-disable-next-line @typescript-eslint/require-await
      gbpReply: jest.fn(async (_i: unknown, name: string, comment: string) => {
        find(name).reviewReply = { comment, updateTime: minutesAgo(0) };
        replies.push([name, comment]);
      }),
      // eslint-disable-next-line @typescript-eslint/require-await
      gbpDeleteReply: jest.fn(async (_i: unknown, name: string) => {
        delete find(name).reviewReply;
      }),
      gbpCreatePost: jest.fn().mockResolvedValue({}),
    };
    ai = { complete: jest.fn().mockResolvedValue({ content: '"Thank you!"' }) };
    service = new GoogleBusinessService(
      ds.getRepository(GbpConfig),
      ds.getRepository(GbpReview),
      api as never,
      {
        // Here a connection has the id of its business. The real lookup also takes the business, so another one's connection is not found.
        findOne: (id: string, businessId: string) =>
          id === businessId
            ? Promise.resolve({ id, type: 'google_business' })
            : Promise.reject(new Error('Integration not found')),
        findAll: () => Promise.resolve([]),
      } as never,
      ai as never,
      {
        sendText: (sessionId: string, m: { chatId: string; text: string }) =>
          Promise.resolve(sends.push({ sessionId, ...m })),
      } as never,
      businesses,
      new CampaignService(
        {} as never,
        {} as never,
        {} as never,
        ds.getRepository(ContactConsent),
        {} as never,
        businesses,
        {} as never,
        ds.getRepository(Conversation),
      ),
    );
    gbp = new GoogleBusinessController(service, businesses);
  });

  afterEach(async () => {
    jest.useRealTimers();
    await ds.destroy();
  });

  const review = (id: string, over: Partial<GoogleReview> = {}): GoogleReview => ({
    name: `${SHOP.name}/reviews/${id}`,
    starRating: 'FIVE',
    comment: `Text ${id}`,
    createTime: minutesAgo(60),
    updateTime: minutesAgo(60),
    reviewer: { displayName: 'Asha Shah' },
    ...over,
  });
  const connect = (over: Record<string, unknown> = {}, key = me) =>
    gbp.updateConfig(key, { integrationId: key.businessId, locations: [SHOP], enabled: true, ...over });
  const rows = async (key = me) =>
    Object.fromEntries((await gbp.reviews(key)).map(r => [r.reviewName.split('/').pop()!, r]));
  async function finish<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const end = work.finally(() => (done = true));
    end.catch(() => undefined); // the caller gets the error from the return
    while (!done) await jest.advanceTimersByTimeAsync(1500);
    return end;
  }

  describe('sync', () => {
    it('stores and drafts a new review once', async () => {
      await connect({ signature: 'Team Shop' });
      google = [review('a')];
      expect(await gbp.sync(me)).toMatchObject({ fetched: 1, newReviews: 1, drafted: 1, published: 0, errors: [] });
      expect((await rows()).a).toMatchObject({
        stars: 5,
        status: 'pending_review',
        draft: 'Thank you!\n\nTeam Shop',
        locationTitle: 'Shop',
      });
      google.unshift(review('b'));
      expect(await gbp.sync(me)).toMatchObject({ newReviews: 1, drafted: 1 });
      expect(await gbp.sync(me)).toMatchObject({ newReviews: 0, drafted: 0 });
      expect(Object.keys(await rows()).sort()).toEqual(['a', 'b']);
      expect(replies).toEqual([]); // drafts wait for a person
      expect((await gbp.getConfig(me)).config.locations[0]).toMatchObject({ averageRating: 4.5, totalReviewCount: 9 });
    });

    it('drafts a new answer when the customer rewrites the review, also an answered one', async () => {
      await connect();
      google = [review('a'), review('b')];
      await gbp.sync(me);
      await gbp.publish(me, (await rows()).a.id, {});
      Object.assign(google[0], { comment: 'Now bad', starRating: 'ONE', updateTime: minutesAgo(1) });
      delete google[0].reviewReply;
      ai.complete.mockResolvedValue({ content: 'We are sorry.' });
      expect(await gbp.sync(me)).toMatchObject({ newReviews: 0, drafted: 1 });
      const after = await rows();
      expect(after.a).toMatchObject({ stars: 1, comment: 'Now bad', status: 'pending_review', draft: 'We are sorry.' });
      expect(after.b.draft).toBe('Thank you!');
    });

    it('leaves a skipped review alone when it is rewritten', async () => {
      await connect();
      google = [review('a')];
      await gbp.sync(me);
      await gbp.skip(me, (await rows()).a.id, {});
      Object.assign(google[0], { comment: 'Other words', updateTime: minutesAgo(1) });
      expect(await gbp.sync(me)).toMatchObject({ drafted: 0 });
      expect((await rows()).a.status).toBe('skipped');
    });

    it('sees an answer written or removed on Google itself', async () => {
      await connect();
      google = [review('a')];
      await gbp.sync(me);
      google[0].reviewReply = { comment: 'From my phone', updateTime: minutesAgo(1) };
      await gbp.sync(me);
      expect((await rows()).a).toMatchObject({ status: 'replied', replyText: 'From my phone', repliedBy: 'google' });
      delete google[0].reviewReply;
      expect(await gbp.sync(me)).toMatchObject({ drafted: 1 });
      expect((await rows()).a).toMatchObject({ status: 'pending_review', replyText: '' });
    });

    it('a review removed on Google is never marked as answered', async () => {
      await connect();
      google = [review('a'), review('b')];
      await gbp.sync(me);
      google.shift();
      const { a, b } = await rows();
      expect(await gbp.publishAll(me, { ids: [a.id, b.id] })).toEqual({ published: 1, failed: 1 });
      expect((await rows()).a).toMatchObject({ status: 'failed', error: 'Requested entity was not found' });
      expect(replies.map(r => r[0])).toEqual([b.reviewName]);
    });

    it('answers on its own only the ratings the owner allowed', async () => {
      await connect({ autoPublishMinStars: 5 });
      google = [review('a'), review('b', { starRating: 'FOUR' })];
      expect(await gbp.sync(me)).toMatchObject({ drafted: 2, published: 1 });
      expect(await rows()).toMatchObject({
        a: { status: 'replied', repliedBy: 'autopilot' },
        b: { status: 'pending_review' },
      });
    });

    it('holds a reply that offers a reward, and retries the draft after an AI outage', async () => {
      await connect({ autoPublishMinStars: 5 });
      google = [review('a')];
      ai.complete.mockRejectedValueOnce(new Error('AI is down'));
      expect((await gbp.sync(me)).errors).toEqual(['AI draft: AI is down']);
      expect((await rows()).a.status).toBe('new');
      ai.complete.mockResolvedValue({ content: 'Here is a coupon for you' });
      expect(await gbp.sync(me)).toMatchObject({ drafted: 1, published: 0 });
      await expect(gbp.publish(me, (await rows()).a.id, {})).rejects.toThrow('must not offer rewards');
    });

    it("the timer leaves a business alone once Kirti's hire has ended", async () => {
      await connect();
      let ended = true;
      const planEnded = jest.fn(() => Promise.resolve(ended));
      Object.assign(service, { limits: { planEnded } });
      await service.tick();
      expect(planEnded).toHaveBeenCalledWith(me.businessId, 'google');
      expect(api.gbpReviews).not.toHaveBeenCalled();
      ended = false;
      await service.tick();
      expect(api.gbpReviews).toHaveBeenCalledTimes(1);
    });

    it('the timer syncs a business when its time has come, and waits after an error', async () => {
      await connect({ syncMinutes: 30 });
      await service.tick();
      await service.tick();
      expect(api.gbpReviews).toHaveBeenCalledTimes(1);
      await ds.getRepository(GbpConfig).update({ businessId: me.businessId! }, { integrationId: 'gone' });
      const later = new Date(Date.now() + 31 * 60_000);
      await service.tick(later);
      const { config } = await gbp.getConfig(me);
      expect(config).toMatchObject({ lastError: 'Integration not found', lastSyncAt: later });
    });
  });

  describe('low rating alerts', () => {
    const alerts = () => ({ alertSessionId: myNumber, alertPhone: `+${P1}`, alertMaxStars: 3 });

    it('go to the owner once per review, and again when it is rewritten', async () => {
      await connect(alerts());
      google = [review('a', { starRating: 'TWO' }), review('b')];
      expect(await gbp.sync(me)).toMatchObject({ alerted: 1 });
      await gbp.sync(me);
      expect(sends).toHaveLength(1);
      expect(sends[0]).toMatchObject({ sessionId: myNumber, chatId: `${P1}@c.us` });
      expect(sends[0].text).toContain('New 2-star Google review for Shop');
      Object.assign(google[0], { comment: 'Worse', updateTime: minutesAgo(1) });
      await gbp.sync(me);
      expect(sends).toHaveLength(2);
    });

    it("never use another business's WhatsApp number: not in Settings, not from a saved row", async () => {
      await expect(connect({ ...alerts(), alertSessionId: theirNumber })).rejects.toThrow('not available to you');
      expect((await gbp.getConfig(me)).config.alertSessionId).toBe('');
      await connect(alerts());
      await ds.getRepository(GbpConfig).update({ businessId: me.businessId! }, { alertSessionId: theirNumber });
      google = [review('a', { starRating: 'ONE' })];
      const summary = await gbp.sync(me);
      expect(summary).toMatchObject({ alerted: 0, drafted: 1 });
      expect(summary.errors[0]).toContain('does not belong to this business');
      expect(sends).toEqual([]);
    });
  });

  describe('review requests', () => {
    const ask = (sessionId: string, phones: string[], key = me) =>
      finish(gbp.requestReviews(key, { sessionId, contacts: phones.map(phone => ({ name: 'Asha Shah', phone })) }));

    it("refuses another business's WhatsApp number", async () => {
      await connect();
      await expect(ask(theirNumber, [P1])).rejects.toThrow('not available to you');
      await expect(ask('', [P1])).rejects.toThrow('Pick the WhatsApp number');
      expect(sends).toEqual([]);
    });

    it('skips people who opted out, by STOP in the chat or by a consent record', async () => {
      await connect();
      const businessId = me.businessId!;
      await ds
        .getRepository(Conversation)
        .save({ businessId, sessionId: myNumber, chatId: `${P1}@c.us`, tags: ['dnd'] });
      await ds
        .getRepository(ContactConsent)
        .save({ businessId, waContactId: P2, channel: 'whatsapp', status: ConsentStatus.OPTED_OUT });
      const res = await ask(myNumber, [P1, P2, P3]);
      expect(res.sent).toBe(1);
      expect(res.failed.map(f => f.phone)).toEqual([P1, P2]);
      expect(sends.map(s => s.chatId)).toEqual([`${P3}@c.us`]);
      expect(sends[0].text).toContain('Hi Asha');
      expect(sends[0].text).toContain(SHOP.reviewUrl);
    });

    it('needs a location with a review link and 1 to 100 real numbers', async () => {
      await expect(ask(myNumber, [P1])).rejects.toThrow('no review link');
      await connect();
      await expect(ask(myNumber, ['12'])).rejects.toThrow('at least one phone number');
      await expect(ask(myNumber, Array<string>(101).fill(P1))).rejects.toThrow('at most 100');
      expect(sends).toEqual([]);
    });
  });

  it("another business's review is 'not found' on every route", async () => {
    await connect();
    await connect({}, other);
    google = [review('a')];
    await gbp.sync(me);
    const { id } = (await rows()).a;
    const calls: Array<() => Promise<unknown>> = [
      () => gbp.redraft(other, id),
      () => gbp.saveDraft(other, id, { text: 'stolen' }),
      () => gbp.publish(other, id, { text: 'stolen' }),
      () => gbp.deleteReply(other, id),
      () => gbp.skip(other, id, {}),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow('Review not found');
    expect(await gbp.publishAll(other, { ids: [id] })).toEqual({ published: 0, failed: 0 });
    expect(await gbp.publishAll(other)).toEqual({ published: 0, failed: 0 });
    expect(await gbp.reviews(other)).toEqual([]);
    expect(await gbp.overview(other)).toMatchObject({ total: 0 });
    expect(replies).toEqual([]);
    expect((await rows()).a).toMatchObject({ draft: 'Thank you!', status: 'pending_review' });
    // Nor can it pick the other one's Google connection.
    await expect(connect({ integrationId: me.businessId }, other)).rejects.toThrow('Integration not found');
  });

  it('publish all sends only the listed replies and refuses a list that is not review ids', async () => {
    await connect();
    google = ['a', 'b', 'c'].map(id => review(id));
    await gbp.sync(me);
    const { a, b, c } = await rows();
    expect(await gbp.publishAll(me, { ids: [a.id, c.id, randomUUID()] })).toEqual({ published: 2, failed: 0 });
    expect(replies.map(r => r[0]).sort()).toEqual([a.reviewName, c.reviewName].sort());
    expect((await rows()).b.status).toBe('pending_review');
    await expect(gbp.publishAll(me, { ids: ['1 OR 1=1'] })).rejects.toThrow('review ids');
    await expect(gbp.publishAll(me, { ids: Array<string>(101).fill(b.id) })).rejects.toThrow('at most 100');
    expect(await gbp.publishAll(me)).toEqual({ published: 1, failed: 0 }); // without a list: every waiting one
  });

  it('a reply can be edited, published, taken back and counted', async () => {
    await connect();
    google = [review('a'), review('b', { starRating: 'ONE' })];
    await gbp.sync(me);
    const { a } = await rows();
    await gbp.saveDraft(me, a.id, { text: ' Better words ' });
    expect(await gbp.publish(me, a.id, {})).toMatchObject({ status: 'replied', repliedBy: 'user:Mine' });
    expect(replies).toEqual([[a.reviewName, 'Better words']]);
    await expect(gbp.skip(me, a.id, {})).rejects.toThrow('already answered');
    expect(await gbp.overview(me)).toMatchObject({ total: 2, average: 3, replied: 1, waiting: 1, responseRate: 50 });
    expect((await gbp.reviews(me, 'replied', '5', SHOP.name, 'asha')).map(r => r.id)).toEqual([a.id]);
    expect(await gbp.deleteReply(me, a.id)).toMatchObject({ status: 'pending_review', draft: 'Better words' });
    expect(google[0].reviewReply).toBeUndefined();
    api.gbpReply.mockRejectedValue(new Error('quota'));
    await expect(gbp.publish(me, a.id, {})).rejects.toThrow('Google did not accept the reply: quota');
    expect((await rows()).a).toMatchObject({ status: 'failed', draft: 'Better words' });
  });

  it('a post goes to the chosen locations of this business only', async () => {
    const second = { ...SHOP, name: 'accounts/1/locations/2', title: 'Second' };
    await connect({ locations: [SHOP, second] });
    const post = { summary: 'Open on Sunday', locationNames: [second.name, 'accounts/9/locations/9'] };
    expect(await gbp.createPost(me, post)).toEqual({ posted: ['Second'], failed: [] });
    expect(api.gbpCreatePost).toHaveBeenCalledTimes(1);
    api.gbpCreatePost.mockRejectedValueOnce(new Error('quota'));
    expect((await gbp.createPost(me, post)).failed).toEqual([
      { name: second.name, location: 'Second', error: 'quota' },
    ]);
    await expect(gbp.createPost(me, { summary: '' })).rejects.toThrow('Write the post text');
    await expect(gbp.createPost(me, { ...post, url: 'http://x' })).rejects.toThrow('https://');
    await expect(gbp.createPost(me, { ...post, locationNames: ['none'] })).rejects.toThrow('at least one location');
    ai.complete.mockResolvedValue({ content: ' Come by! ' });
    expect(await gbp.writePost(me, { topic: 'Sunday' })).toEqual({ summary: 'Come by!' });
  });
});
