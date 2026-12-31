import {
  callAt,
  cleanPipeline,
  DEFAULT_PIPELINE,
  discoveryFor,
  emailAt,
  followUpAt,
  isStopped,
  LeadSignals,
  LeadTiming,
  localDayStart,
  stageOf,
  temperatureOf,
} from './pipeline-rules';

const HOUR = 3_600_000;
const DAY = 86_400_000;
const now = new Date('2026-12-02T10:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms);

const signals = (over: Partial<LeadSignals> = {}): LeadSignals => ({
  status: 'contacted',
  intent: '',
  stage: 'initial_outreach',
  callOutcome: null,
  callTemperature: null,
  hasCall: false,
  ...over,
});

const timing = (over: Partial<LeadTiming> = {}): LeadTiming => ({
  status: 'contacted',
  channel: 'whatsapp',
  phone: '919876543210',
  email: 'owner@shop.in',
  firstWhatsAppAt: ago(4 * DAY),
  lastWhatsAppAt: ago(3 * DAY),
  pendingWhatsApp: 0,
  pending: 0,
  hasCall: false,
  callOpen: false,
  conversationStatus: 'open',
  thread: [],
  dealClosed: false,
  lastRuleNudgeAt: null,
  ...over,
});

const on = { ...DEFAULT_PIPELINE, enabled: true, queries: ['dentist', 'gym'], locations: ['Surat', 'Vadodara'] };

describe('cleanPipeline', () => {
  it('starts switched off with safe defaults', () => {
    expect(cleanPipeline(null, null)).toEqual(DEFAULT_PIPELINE);
  });

  it('clamps numbers, trims and de-duplicates lists', () => {
    const s = cleanPipeline({
      enabled: true,
      queries: [' dentist ', 'dentist', '', 7],
      leadsPerDay: 99999,
      callAfterHours: -5,
      followUpDays: { hot: 0, warm: 'x' },
    });
    expect(s.enabled).toBe(true);
    expect(s.queries).toEqual(['dentist']);
    expect(s.leadsPerDay).toBe(500);
    expect(s.callAfterHours).toBe(0);
    expect(s.followUpDays).toEqual({ hot: 1, warm: 3 });
  });

  it('keeps saved values a partial update leaves out, and never takes bookkeeping from the caller', () => {
    const saved = { ...on, callAfterHours: 48, lastDiscoveryDay: '2026-12-01', lastRunAt: 'x' };
    const s = cleanPipeline({ enabled: false, lastDiscoveryDay: '1999-01-01', lastRunAt: 'hacked' }, saved);
    expect(s.enabled).toBe(false);
    expect(s.callAfterHours).toBe(48);
    expect(s.queries).toEqual(['dentist', 'gym']);
    expect(s.lastDiscoveryDay).toBe('2026-12-01');
    expect(s.lastRunAt).toBe('x');
  });
});

describe('discoveryFor', () => {
  it('runs one search a day and none when off or empty', () => {
    expect(discoveryFor(on, now, 'Asia/Kolkata')?.day).toBe('2026-12-02');
    expect(discoveryFor({ ...on, lastDiscoveryDay: '2026-12-02' }, now, 'Asia/Kolkata')).toBeNull();
    expect(discoveryFor({ ...on, enabled: false }, now, 'Asia/Kolkata')).toBeNull();
    expect(discoveryFor({ ...on, queries: [] }, now, 'Asia/Kolkata')).toBeNull();
  });

  it('uses the local day, so late evening UTC is already tomorrow in India', () => {
    expect(discoveryFor(on, new Date('2026-12-02T20:00:00Z'), 'Asia/Kolkata')?.day).toBe('2026-12-03');
  });

  it('covers every what-and-where pair before repeating', () => {
    const seen = new Set<string>();
    for (let d = 0; d < 4; d++) {
      const s = discoveryFor(on, new Date(now.getTime() + d * DAY), 'UTC')!;
      seen.add(`${s.query}@${s.location}`);
    }
    expect(seen.size).toBe(4);
  });

  it('searches without a place when none is saved', () => {
    expect(discoveryFor({ ...on, locations: [] }, now, 'UTC')?.location).toBe('');
  });
});

describe('localDayStart', () => {
  it('is local midnight, not UTC midnight', () => {
    expect(localDayStart(now, 'Asia/Kolkata').toISOString()).toBe('2026-12-01T18:30:00.000Z');
    expect(localDayStart(now, 'UTC').toISOString()).toBe('2026-12-02T00:00:00.000Z');
    expect(localDayStart(now, 'Not/AZone').toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });
});

describe('rating a lead', () => {
  it('is cold until the lead answers', () => {
    expect(temperatureOf(signals())).toBe('cold');
    expect(stageOf(signals())).toBe('contacted');
    expect(stageOf(signals({ status: 'new' }))).toBe('found');
    expect(stageOf(signals({ hasCall: true, callOutcome: 'no_conversation' }))).toBe('called');
  });

  it('is warm once the lead answers or asks for a callback', () => {
    expect(temperatureOf(signals({ status: 'replied', intent: 'question', stage: 'engaged' }))).toBe('warm');
    expect(stageOf(signals({ status: 'replied', intent: 'objection', stage: 'qualifying' }))).toBe('engaged');
    expect(temperatureOf(signals({ hasCall: true, callOutcome: 'callback' }))).toBe('warm');
  });

  it('is hot on interest, in writing or on a call', () => {
    expect(temperatureOf(signals({ status: 'replied', intent: 'interested', stage: 'engaged' }))).toBe('hot');
    expect(temperatureOf(signals({ status: 'replied', intent: 'question', stage: 'negotiating' }))).toBe('hot');
    expect(temperatureOf(signals({ hasCall: true, callOutcome: 'interested' }))).toBe('hot');
    expect(stageOf(signals({ hasCall: true, callTemperature: 'hot' }))).toBe('qualified');
  });

  it('stops for good on any no', () => {
    for (const s of [
      signals({ status: 'lost' }),
      signals({ status: 'opted_out' }),
      signals({ status: 'replied', stage: 'closed_lost' }),
      signals({ hasCall: true, callOutcome: 'not_interested' }),
      signals({ hasCall: true, callOutcome: 'do_not_call', callTemperature: 'hot' }),
    ]) {
      expect(isStopped(s)).toBe(true);
      expect(stageOf(s)).toBe('stopped');
      expect(temperatureOf(s)).toBe('cold');
    }
    expect(isStopped(signals({ hasCall: true, callOutcome: 'wrong_number' }))).toBe(false);
  });
});

describe('callAt', () => {
  it('rings after the set hours of WhatsApp silence', () => {
    expect(callAt(timing({ firstWhatsAppAt: ago(30 * HOUR) }), on)).toEqual(ago(6 * HOUR));
  });

  it('never rings twice, without a number, before WhatsApp went out, after a reply, or when off', () => {
    expect(callAt(timing({ hasCall: true }), on)).toBeNull();
    expect(callAt(timing({ phone: '' }), on)).toBeNull();
    expect(callAt(timing({ firstWhatsAppAt: null }), on)).toBeNull();
    expect(callAt(timing({ status: 'replied' }), on)).toBeNull();
    expect(callAt(timing(), { ...on, callAfterHours: 0 })).toBeNull();
  });
});

describe('emailAt', () => {
  it('takes over once the WhatsApp sequence is finished and still unanswered', () => {
    expect(emailAt(timing(), on)).toEqual(ago(DAY));
  });

  it('waits for pending WhatsApp messages and for an open call', () => {
    expect(emailAt(timing({ pendingWhatsApp: 1 }), on)).toBeNull();
    expect(emailAt(timing({ callOpen: true }), on)).toBeNull();
  });

  it('does nothing without an address, after the switch, after a reply, or when off', () => {
    expect(emailAt(timing({ email: '' }), on)).toBeNull();
    expect(emailAt(timing({ channel: 'email' }), on)).toBeNull();
    expect(emailAt(timing({ status: 'replied' }), on)).toBeNull();
    expect(emailAt(timing(), { ...on, emailAfterDays: 0 })).toBeNull();
  });
});

describe('followUpAt', () => {
  const agent = (at: Date) => ({ from: 'agent' as const, text: 'hi', at: at.toISOString() });
  const prospect = (at: Date) => ({ from: 'prospect' as const, text: 'tell me more', at: at.toISOString() });
  const replied = (thread: LeadTiming['thread'], over: Partial<LeadTiming> = {}) =>
    timing({ status: 'replied', thread, ...over });

  it('waits after a nudge of a follow-up rule, and ends with a won or lost deal', () => {
    const thread = [prospect(ago(5 * DAY)), agent(ago(4 * DAY))];
    const nudged = ago(HOUR);
    expect(followUpAt(replied(thread, { lastRuleNudgeAt: nudged }), 'hot', on)).toEqual(
      new Date(nudged.getTime() + DAY),
    );
    expect(followUpAt(replied(thread, { dealClosed: true }), 'hot', on)).toBeNull();
    expect(callAt(timing(), on)).not.toBeNull();
    expect(callAt(timing({ dealClosed: true }), on)).toBeNull();
    expect(emailAt(timing(), on)).not.toBeNull();
    expect(emailAt(timing({ dealClosed: true }), on)).toBeNull();
  });

  it('follows up a hot lead daily and a warm lead every three days after our last message', () => {
    const thread = [agent(ago(5 * DAY)), prospect(ago(3 * DAY)), agent(ago(2 * DAY))];
    expect(followUpAt(replied(thread), 'hot', on)).toEqual(ago(DAY));
    expect(followUpAt(replied(thread), 'warm', on)).toEqual(new Date(now.getTime() + DAY));
  });

  it('leaves the lead alone while their message is the last one or something is already queued', () => {
    expect(followUpAt(replied([agent(ago(2 * DAY)), prospect(ago(DAY))]), 'hot', on)).toBeNull();
    expect(followUpAt(replied([prospect(ago(3 * DAY)), agent(ago(2 * DAY))], { pending: 1 }), 'hot', on)).toBeNull();
  });

  it('stops after the allowed number of follow-ups', () => {
    const thread = [prospect(ago(9 * DAY)), agent(ago(8 * DAY)), agent(ago(6 * DAY)), agent(ago(4 * DAY))];
    expect(followUpAt(replied(thread), 'hot', { ...on, maxFollowUps: 2 })).toBeNull();
    expect(followUpAt(replied(thread), 'hot', { ...on, maxFollowUps: 3 })).not.toBeNull();
  });

  it('never follows up a silent lead, a closed conversation or one waiting for a person', () => {
    const thread = [prospect(ago(3 * DAY)), agent(ago(2 * DAY))];
    expect(followUpAt(timing({ thread }), 'cold', on)).toBeNull();
    expect(followUpAt(replied(thread, { conversationStatus: 'closed' }), 'hot', on)).toBeNull();
    expect(followUpAt(replied(thread, { conversationStatus: 'needs_human' }), 'warm', on)).toBeNull();
  });
});
