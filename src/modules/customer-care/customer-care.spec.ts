/* eslint-disable @typescript-eslint/require-await -- repository fakes mirror the async TypeORM API */
import { CustomerCareService, fillCare } from './customer-care.service';
import type { MissedCall } from './entities/customer-care.entity';

function repo<T extends { id?: string }>(rows: T[] = []) {
  return {
    rows,
    create: (x: Partial<T>) => ({ ...x }) as T,
    save: jest.fn(async (x: T) => {
      const saved = { id: `id${rows.length + 1}`, createdAt: new Date(), ...x };
      rows.push(saved);
      return saved;
    }),
    findOne: jest.fn(async () => null as T | null),
    find: jest.fn(async () => [] as T[]),
    update: jest.fn(async () => ({ affected: 1 })),
    exists: jest.fn(async () => false),
  };
}

function setup(opts: { enabled?: boolean; dnd?: boolean; replied?: boolean; ended?: boolean } = {}) {
  const settings = repo([
    {
      id: 's',
      businessId: 'b',
      ownerName: 'Ramesh',
      missedCall: { enabled: opts.enabled ?? true, waitMinutes: 10, callOnNoReply: true },
      assistant: {},
    },
  ]);
  settings.findOne.mockImplementation(async () => settings.rows[0]);
  const missed = repo<MissedCall>();
  const sessions = repo([{ id: 'sess' }]);
  sessions.find.mockResolvedValue([{ id: 'sess' }]);
  const messageRepo = repo();
  messageRepo.exists.mockResolvedValue(!!opts.replied);
  const messages = { sendText: jest.fn(async () => ({})) };
  const calling = {
    isDoNotCall: jest.fn(async () => !!opts.dnd),
    queueCall: jest.fn(async () => ({ id: 'call1' })),
  };
  const engines = { get: () => ({}) };
  const hooks = { register: jest.fn(), unregister: jest.fn() };
  const service = new CustomerCareService(
    settings as never,
    missed as never,
    sessions as never,
    messageRepo as never,
    hooks as never,
    engines as never,
    messages as never,
    calling as never,
    undefined,
    { planEnded: () => Promise.resolve(!!opts.ended) } as never,
  );
  return { service, missed, messages, calling, sessions, messageRepo };
}

describe('fillCare', () => {
  it('fills name and owner, and drops an unknown name cleanly', () => {
    expect(fillCare('Hi {name}, {owner} here.', { name: 'Asha', owner: 'Ramesh' })).toBe('Hi Asha, Ramesh here.');
    expect(fillCare('Hi {name}, {owner} here.', { owner: 'Ramesh' })).toBe('Hi, Ramesh here.');
  });
});

describe('CustomerCareService missed calls', () => {
  it('sends the WhatsApp message and schedules the AI call', async () => {
    const { service, messages } = setup();
    const row = await service.report('b', { phone: '98765 43210', name: 'Asha' });
    expect(row.status).toBe('messaged');
    expect(messages.sendText).toHaveBeenCalledWith('sess', expect.objectContaining({ chatId: '919876543210@c.us' }));
    expect(row.callDueAt!.getTime() - row.messagedAt!.getTime()).toBe(10 * 60_000);
  });

  it('sends one message when the same missed call is reported twice at once', async () => {
    const { service, messages } = setup();
    const report = () => service.report('b', { phone: '9876543210' });
    const rows = await Promise.all([report(), report()]);
    expect(messages.sendText).toHaveBeenCalledTimes(1);
    expect(rows.map(r => r.status).sort()).toEqual(['messaged', 'skipped']);
    await report(); // the claim ends with the first report; from then on the saved row decides
    expect(messages.sendText).toHaveBeenCalledTimes(2);
  });

  it('skips when turned off or the contact opted out', async () => {
    expect((await setup({ enabled: false }).service.report('b', { phone: '9876543210' })).status).toBe('skipped');
    expect((await setup({ dnd: true }).service.report('b', { phone: '9876543210' })).status).toBe('skipped');
  });

  it('sends and calls nothing after the calling hire ended', async () => {
    const { service, missed, messages, calling } = setup({ ended: true });
    expect(await service.report('b', { phone: '9876543210' })).toMatchObject({
      status: 'skipped',
      error: "The calling agent's plan has ended",
    });
    missed.find.mockResolvedValueOnce([{ id: 'm1', businessId: 'b', phone: '+919876543210' } as MissedCall]);
    await service.tick();
    expect(messages.sendText).not.toHaveBeenCalled();
    expect(calling.queueCall).not.toHaveBeenCalled();
    expect(missed.update).toHaveBeenCalledWith('m1', { callDueAt: null });
  });

  it('queues an AI call with the "no WhatsApp reply" greeting when nobody replied', async () => {
    const { service, missed, calling } = setup();
    const due = {
      id: 'm1',
      businessId: 'b',
      phone: '+919876543210',
      name: 'Asha',
      sessionId: 'sess',
      messagedAt: new Date(),
      createdAt: new Date(),
      status: 'messaged',
    };
    missed.find.mockResolvedValueOnce([due as MissedCall]);
    await service.tick();
    const input = (calling.queueCall.mock.calls[0] as unknown[])[1] as { greeting: string; briefing: string };
    expect(input.greeting).toContain('Ramesh');
    expect(input.greeting).toContain('WhatsApp');
    expect(input.briefing).toContain('did not reply');
    expect(missed.update).toHaveBeenCalledWith('m1', { status: 'called', aiCallId: 'call1' });
  });

  it('says that no call was queued when the number opted out meanwhile', async () => {
    const { service, missed, calling } = setup();
    calling.queueCall.mockResolvedValueOnce({ id: 'c', status: 'skipped', error: 'Contact opted out (DND)' } as never);
    const due = { id: 'm1', businessId: 'b', phone: '+919876543210', sessionId: 'sess', createdAt: new Date() };
    missed.find.mockResolvedValueOnce([due as MissedCall]);
    await service.tick();
    expect(missed.update).toHaveBeenCalledWith('m1', {
      status: 'skipped',
      error: 'Contact opted out (DND)',
      aiCallId: 'c',
    });
  });

  it('takes a reply to any WhatsApp number of the business', async () => {
    const { service, missed, calling, sessions, messageRepo } = setup();
    sessions.find.mockResolvedValue([{ id: 'sess' }, { id: 'other' }]);
    messageRepo.exists.mockImplementation((async ({ where }: { where: { sessionId: { value: string[] } } }) =>
      where.sessionId.value.includes('other')) as never);
    const due = { id: 'm1', businessId: 'b', phone: '+919876543210', sessionId: 'sess', createdAt: new Date() };
    missed.find.mockResolvedValueOnce([due as MissedCall]);
    await service.tick();
    expect(calling.queueCall).not.toHaveBeenCalled();
    expect(missed.update).toHaveBeenCalledWith('m1', expect.objectContaining({ status: 'replied' }));
  });

  it('does not call when they replied on WhatsApp', async () => {
    const { service, missed, calling } = setup({ replied: true });
    missed.find.mockResolvedValueOnce([
      { id: 'm1', businessId: 'b', phone: '+919876543210', sessionId: 'sess', createdAt: new Date() } as MissedCall,
    ]);
    await service.tick();
    expect(calling.queueCall).not.toHaveBeenCalled();
    expect(missed.update).toHaveBeenCalledWith('m1', expect.objectContaining({ status: 'replied' }));
  });
});
