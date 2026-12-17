import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import type { ApiKey } from '../auth/entities/api-key.entity';
import { CampaignService } from '../campaign/campaign.service';
import { ConsentStatus, ContactConsent } from '../campaign/entities/contact-consent.entity';
import { Conversation } from '../conversation/entities/conversation.entity';
import { Session } from '../session/entities/session.entity';
import { LibraryAutomation, LibraryItem, LibraryRun } from './entities/library.entity';
import { LibraryController } from './library.controller';
import { LibraryService } from './library.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const me = { id: 'k1', businessId: 'mine' } as ApiKey;
const other = { id: 'k2', businessId: 'theirs' } as ApiKey;
const [P1, P2, P3] = ['919999999991', '919999999992', '919999999993'];
const DAILY = { kind: 'daily' as const, time: '09:00', timezone: 'Asia/Kolkata' };
const PNG = { base64: Buffer.from('png').toString('base64'), mimetype: 'image/png' };

/** The real service, controller, opt-out check and tables; only WhatsApp, the files and the AI are fakes. */
describe('library posts and automations', () => {
  let ds: DataSource;
  let service: LibraryService;
  let library: LibraryController;
  let sends: string[];
  let failFor: Set<string>;
  let files: Map<string, Buffer>;
  let status: { postTextStatus: jest.Mock; postImageStatus: jest.Mock; postVideoStatus: jest.Mock };
  let messages: { sendText: jest.Mock; sendImage: jest.Mock; sendVideo: jest.Mock };
  let suspended: string[];
  let myNumber: string;
  let theirNumber: string;

  /** Another server on the same database. */
  const server = () =>
    new LibraryService(
      ds.getRepository(LibraryItem),
      ds.getRepository(LibraryAutomation),
      ds.getRepository(LibraryRun),
      ds.getRepository(Session),
      {
        putFile: (path: string, data: Buffer) => Promise.resolve(files.set(path, data)),
        getFile: (path: string) =>
          files.has(path) ? Promise.resolve(files.get(path)) : Promise.reject(new Error('file is gone')),
        deleteFile: (path: string) => Promise.resolve(files.delete(path)),
      } as never,
      messages as never,
      status as never,
      new CampaignService(
        {} as never,
        {} as never,
        {} as never,
        ds.getRepository(ContactConsent),
        {} as never,
        {} as never,
        {} as never,
        ds.getRepository(Conversation),
      ),
      { complete: () => Promise.resolve({ content: ' Draft ' }) } as never,
      { suspendedIds: () => Promise.resolve(suspended) } as never,
    );

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['Date', 'nextTick', 'setImmediate', 'queueMicrotask'] });
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [ContactConsent, Conversation, LibraryAutomation, LibraryItem, LibraryRun, Session],
      synchronize: true,
    });
    await ds.initialize();
    sends = [];
    failFor = new Set();
    files = new Map();
    suspended = [];
    const send = (kind: string) =>
      jest.fn((_session: string, m: { chatId: string; text?: string; caption?: string }) => {
        const phone = m.chatId.replace('@c.us', '');
        if (failFor.has(phone)) return Promise.reject(new Error('not on WhatsApp'));
        return Promise.resolve(sends.push(`${kind} ${phone} ${m.text ?? m.caption}`));
      });
    messages = { sendText: send('text'), sendImage: send('image'), sendVideo: send('video') };
    const post = () => jest.fn().mockResolvedValue({});
    status = { postTextStatus: post(), postImageStatus: post(), postVideoStatus: post() };
    const number = async (businessId: string) =>
      (await ds.getRepository(Session).save({ name: `${businessId}-number`, businessId })).id;
    myNumber = await number('mine');
    theirNumber = await number('theirs');
    service = server();
    library = new LibraryController(service, {} as never);
  });

  afterEach(async () => {
    jest.useRealTimers();
    await ds.destroy();
  });

  const item = (title: string, key = me) => library.createItem(key, { title, text: title });
  const automation = (itemIds: string[], over: object = {}) =>
    library.createAutomation(me, {
      name: 'Daily post',
      itemIds,
      sessionId: myNumber,
      chatIds: [P1],
      schedule: DAILY,
      ...over,
    });
  const makeDue = (id: string) =>
    ds.getRepository(LibraryAutomation).update(id, { nextRunAt: new Date(Date.now() - 60_000) });
  const stored = (id: string) => ds.getRepository(LibraryAutomation).findOneByOrFail({ id });
  /** Moves the fake clock until the work ends, so the gap between two sends costs no time. */
  async function finish<T>(work: Promise<T>): Promise<T> {
    let done = false;
    const end = work.finally(() => (done = true));
    end.catch(() => undefined); // the caller gets the error from the return
    while (!done) await jest.advanceTimersByTimeAsync(100);
    return end;
  }

  it("refuses another business's WhatsApp number: post now, new automation, changed automation", async () => {
    const { id } = await item('Offer');
    const target = { sessionId: theirNumber, chatIds: [P1], postToStatus: true };
    await expect(library.postNow(me, id, target)).rejects.toThrow('does not belong to this business');
    await expect(automation([id], target)).rejects.toThrow('does not belong to this business');
    const mine = await automation([id]);
    await expect(
      library.updateAutomation(me, mine.id, { name: 'x', itemIds: [id], schedule: DAILY, ...target }),
    ).rejects.toThrow('does not belong to this business');
    expect((await stored(mine.id)).sessionId).toBe(myNumber);
    expect(await library.runs(me)).toEqual([]);
    expect(sends).toEqual([]);
    expect(status.postTextStatus).not.toHaveBeenCalled();
  });

  it("an id of another business is 'not found' on every route", async () => {
    const post = await item('Offer');
    const a = await automation([post.id]);
    const target = { sessionId: theirNumber, chatIds: [P1] };
    const body = { name: 'x', itemIds: [post.id], schedule: DAILY, ...target };
    const calls: Array<[() => Promise<unknown>, string]> = [
      [() => library.updateItem(other, post.id, { title: 'stolen', text: 'x' }), 'Post not found'],
      [() => library.deleteItem(other, post.id), 'Post not found'],
      [() => library.itemMedia(other, post.id, {} as never), 'Post not found'],
      [() => library.postNow(other, post.id, target), 'Post not found'],
      [() => library.createAutomation(other, body), 'no longer exist'],
      [() => library.toggleAutomation(other, a.id, { enabled: false }), 'Automation not found'],
      [() => library.runAutomation(other, a.id), 'Automation not found'],
      [() => library.deleteAutomation(other, a.id), 'Automation not found'],
    ];
    for (const [call, error] of calls) await expect(call()).rejects.toThrow(error);
    const own = await item('Theirs', other);
    await expect(library.updateAutomation(other, a.id, { ...body, itemIds: [own.id] })).rejects.toThrow(
      'Automation not found',
    );
    expect((await library.listItems(other)).map(i => i.title)).toEqual(['Theirs']);
    expect(await library.listAutomations(other)).toEqual([]);
    expect(await library.overview(other)).toMatchObject({ items: 1, activeAutomations: 0 });
    expect(await library.listItems(me)).toMatchObject([{ title: 'Offer' }]);
    expect(await stored(a.id)).toMatchObject({ enabled: true });
    expect(sends).toEqual([]);
  });

  it('skips people who opted out, by STOP in the chat or by a consent record', async () => {
    const { id } = await item('Offer');
    await ds
      .getRepository(Conversation)
      .save({ businessId: 'mine', sessionId: myNumber, chatId: `${P1}@c.us`, tags: ['dnd'] });
    await ds
      .getRepository(ContactConsent)
      .save({ businessId: 'mine', waContactId: P2, channel: 'whatsapp', status: ConsentStatus.OPTED_OUT });
    const run = await finish(library.postNow(me, id, { sessionId: myNumber, chatIds: [P1, P2, P3] }));
    expect(run).toMatchObject({ sent: 1, skipped: 2, failed: 0 });
    expect(sends).toEqual([`text ${P3} Offer`]);
  });

  it('rotates through its posts, one per run, and plans the next run', async () => {
    const ids = [(await item('One')).id, (await item('Two')).id];
    const { id } = await automation(ids);
    for (let i = 0; i < 3; i++) {
      await makeDue(id);
      await finish(service.tick());
      await finish(service.tick()); // nothing is due any more
    }
    expect(sends).toEqual([`text ${P1} One`, `text ${P1} Two`, `text ${P1} One`]);
    const after = await stored(id);
    expect(after).toMatchObject({ cursor: 1, runCount: 3, enabled: true, lastError: null });
    expect(after.nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await library.listItems(me)).find(i => i.title === 'One')).toMatchObject({ useCount: 2 });
  });

  it('two schedulers running at once post it one time', async () => {
    const { id } = await automation([(await item('One')).id], { chatIds: [P1, P2] });
    await makeDue(id);
    await finish(Promise.all([service.tick(), server().tick()]));
    expect(sends).toEqual([`text ${P1} One`, `text ${P2} One`]);
    expect(await library.runs(me)).toHaveLength(1);
  });

  it('names the chats that failed, and a retry with them reaches only those', async () => {
    const post = await item('One');
    const { id } = await automation([post.id], { chatIds: [P1, P2, P3] });
    failFor.add(P2);
    await makeDue(id);
    await finish(service.tick());
    const [run] = await library.runs(me);
    expect(run).toMatchObject({ sent: 2, failed: 1, running: false, failedChatIds: [`${P2}@c.us`] });
    expect((await stored(id)).lastError).toContain('not on WhatsApp');
    sends = [];
    failFor.clear();
    await finish(library.postNow(me, post.id, { sessionId: run.sessionId, chatIds: run.failedChatIds! }));
    expect(sends).toEqual([`text ${P2} One`]);
  });

  it('a double click on "Run now" posts once', async () => {
    const { id } = await automation([(await item('One')).id]);
    const clicks = [service.runAutomationNow('mine', id), service.runAutomationNow('mine', id)];
    const results = await finish(Promise.allSettled(clicks));
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(sends).toHaveLength(1);
  });

  it('"Run now" posts the next item, and a second click while it sends is refused', async () => {
    const { id } = await automation([(await item('One')).id], { chatIds: [P1, P2] });
    const before = (await stored(id)).nextRunAt;
    const first = library.runAutomation(me, id);
    await jest.advanceTimersByTimeAsync(100);
    await expect(library.runAutomation(me, id)).rejects.toThrow('already posting');
    await makeDue(id); // its time comes while "Run now" is still sending
    await finish(Promise.all([first, service.tick()]));
    expect(sends).toHaveLength(2);
    expect((await stored(id)).nextRunAt).toEqual(before);
  });

  it('a one-time schedule runs once and turns itself off', async () => {
    const at = new Date(Date.now() + 3_600_000);
    const once = { kind: 'once' as const, at: at.toISOString(), timezone: 'Asia/Kolkata' };
    const { id } = await automation([(await item('One')).id], { schedule: once });
    await finish(service.tick(new Date(at.getTime() - 1000)));
    expect(sends).toEqual([]);
    await finish(service.tick(at));
    await finish(service.tick(new Date(at.getTime() + 60_000)));
    expect(sends).toHaveLength(1);
    expect(await stored(id)).toMatchObject({ enabled: false, nextRunAt: null });
  });

  it('sends nothing while switched off or when the business is deactivated', async () => {
    const { id } = await automation([(await item('One')).id]);
    await library.toggleAutomation(me, id, { enabled: false });
    await makeDue(id);
    await finish(service.tick());
    await library.toggleAutomation(me, id, { enabled: true });
    await makeDue(id);
    suspended = ['mine'];
    await finish(service.tick());
    expect(sends).toEqual([]);
    suspended = [];
    await finish(service.tick());
    expect(sends).toHaveLength(1);
  });

  it('a photo goes to Status and chats; a missing file is reported, not sent as text', async () => {
    const photo = await library.createItem(me, { title: 'Photo', text: 'New', media: PNG });
    expect(photo.type).toBe('image');
    const target = { sessionId: myNumber, postToStatus: true, chatIds: [P1] };
    expect(await finish(library.postNow(me, photo.id, target))).toMatchObject({ postedToStatus: true, sent: 1 });
    expect(status.postImageStatus).toHaveBeenCalledWith(myNumber, PNG, { caption: 'New' });
    expect(sends).toEqual([`image ${P1} New`]);
    files.clear();
    expect(await finish(library.postNow(me, photo.id, target))).toMatchObject({ sent: 0, error: 'file is gone' });
    expect(sends).toHaveLength(1);
  });

  it('a Status that fails does not stop the chats', async () => {
    status.postVideoStatus.mockRejectedValue(new Error('too long'));
    const video = await library.createItem(me, { title: 'V', media: { ...PNG, mimetype: 'video/mp4' } });
    const run = await finish(library.postNow(me, video.id, { sessionId: myNumber, postToStatus: true, chatIds: [P1] }));
    expect(run).toMatchObject({ postedToStatus: false, sent: 1, error: 'Status: too long' });
  });

  it('checks a post and an automation before saving them', async () => {
    await expect(library.createItem(me, { title: 'Empty' })).rejects.toThrow('Write the post text');
    const { id } = await item('One');
    await expect(automation([])).rejects.toThrow('at least one post');
    await expect(automation([randomUUID()])).rejects.toThrow('no longer exist');
    await expect(automation([id], { chatIds: [' '] })).rejects.toThrow('at least one chat');
    await expect(automation([id], { chatIds: ['call me'] })).rejects.toThrow('not a phone number');
    await expect(automation([id], { schedule: { ...DAILY, time: '25:00' } })).rejects.toThrow('Pick a time');
    await automation([id]);
    await expect(library.deleteItem(me, id)).rejects.toThrow('Used by automation "Daily post"');
    const [a] = await library.listAutomations(me);
    await library.deleteAutomation(me, a.id);
    expect(await library.deleteItem(me, id)).toEqual({ deleted: true });
  });

  it('a replaced or deleted photo is removed from storage', async () => {
    const { id } = await library.createItem(me, { title: 'P', media: PNG });
    const [first] = files.keys();
    await library.updateItem(me, id, { title: 'P', media: PNG });
    expect(files.size).toBe(1);
    expect(files.has(first)).toBe(false);
    expect((await service.itemMedia('mine', id)).mimetype).toBe('image/png');
    await library.deleteItem(me, id);
    expect(files.size).toBe(0);
  });

  it('closes a run that a restart cut off', async () => {
    await ds
      .getRepository(LibraryRun)
      .save({ businessId: 'mine', sessionId: myNumber, itemTitle: 'One', sent: 3, running: true });
    service.onModuleInit();
    await jest.advanceTimersByTimeAsync(10);
    service.onModuleDestroy();
    expect(await library.runs(me)).toMatchObject([
      { running: false, sent: 3, error: expect.stringContaining('restart') as string },
    ]);
  });
});
