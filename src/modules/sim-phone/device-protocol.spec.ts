import { parseDeviceMessage } from './device-protocol';

const call = {
  type: 'call',
  eventId: 'e1',
  deviceCallId: 'c1',
  direction: 'in',
  number: '+919876543210',
  state: 'ringing',
  at: 1_798_000_000_000,
};
const parse = (value: unknown) => parseDeviceMessage(JSON.stringify(value));

describe('parseDeviceMessage', () => {
  it('reads a good message and drops fields it does not know', () => {
    expect(parse({ ...call, somethingNew: 1 })).toEqual({ ok: call });
  });

  it.each([
    ['not JSON', 'nope'],
    ['null', 'null'],
    ['a list', '[]'],
    ['an unknown type', '{"type":"other"}'],
  ])('refuses %s', (_name, text) => {
    expect(parseDeviceMessage(text)).toEqual({ ok: null, eventId: undefined });
  });

  it('reads the call list messages, and refuses a list call without the consent', () => {
    const listId = '11111111-1111-4111-8111-111111111111';
    const listCall = {
      type: 'listCall',
      requestId: 'r1',
      listId,
      agentId: listId,
      consentConfirmed: true,
      only: 'new',
    };
    expect(parse(listCall).ok).toMatchObject({ type: 'listCall' });
    expect(parse({ ...listCall, consentConfirmed: false }).ok).toBeNull();
    expect(parse({ type: 'listContacts', listId, page: 1, status: 'interested' }).ok).toMatchObject({ page: 1 });
    expect(parse({ type: 'listContacts', listId, page: 0 }).ok).toBeNull();
    expect(parse({ type: 'contactUpdate', eventId: 'e1', listId, contactId: listId, status: 'maybe' }).ok).toBeNull();
    expect(
      parse({ type: 'callNote', eventId: 'e2', deviceCallId: 'c1', reply: 'callback', note: 'x' }).ok,
    ).toMatchObject({
      type: 'callNote',
    });
    expect(parse({ type: 'brief', number: '' }).ok).toBeNull();
  });

  it('names the event it refused, so the phone can drop it', () => {
    expect(parse({ ...call, state: 'flying' })).toEqual({ ok: null, eventId: 'e1' });
    expect(parse({ ...call, eventId: 'x'.repeat(65) })).toEqual({ ok: null, eventId: undefined });
  });

  it.each([
    ['a SIM slot that is not there', { ...call, simSlot: 9 }],
    ['a time that is no number', { ...call, at: 'now' }],
    ['a command id that is no uuid', { type: 'refused', commandId: '1', error: 'x' }],
    ['an endless number', { ...call, number: '9'.repeat(31) }],
  ])('refuses %s', (_name, value) => {
    expect(parse(value).ok).toBeNull();
  });

  describe('from the app itself', () => {
    const ai = {
      type: 'aiCall',
      requestId: 'r1',
      agentId: '11111111-1111-4111-8111-111111111111',
      number: '+91 98765-43210',
    };
    const entry = {
      id: '42',
      number: '+919876543210',
      direction: 'in',
      outcome: 'missed',
      at: 1_798_000_000_000,
      seconds: 0,
    };

    it('reads an AI call and a part of the history', () => {
      expect(parse({ ...ai, greeting: 'Hi', briefing: 'Called back' }).ok).toMatchObject({ type: 'aiCall' });
      expect(parse({ type: 'history', entries: [entry] }).ok).toMatchObject({ type: 'history' });
    });

    it.each([
      ['an agent id that is no uuid', { ...ai, agentId: 'a1' }],
      ['letters in the number', { ...ai, number: '98765abc' }],
      ['a very long briefing', { ...ai, briefing: 'x'.repeat(1001) }],
      ['an empty history', { type: 'history', entries: [] }],
      ['101 calls at once', { type: 'history', entries: Array(101).fill(entry) }],
      ['a history id with letters', { type: 'history', entries: [{ ...entry, id: '4a' }] }],
      ['a call of more than a day', { type: 'history', entries: [{ ...entry, seconds: 86_401 }] }],
      ['an unknown outcome', { type: 'history', entries: [{ ...entry, outcome: 'great' }] }],
    ])('refuses %s', (_name, value) => {
      expect(parse(value).ok).toBeNull();
    });
  });
});
