import { EventEmitter } from 'events';
import WebSocket from 'ws';
import { CallTokens, ExotelTransport, PlivoTransport, mulawToPcm16, pcm16ToMulaw } from './transports';
import { callLinks, telephonyCredentials } from './telephony';
import { PlivoClient, parsePlivoStatus, plivoStreamXml } from './plivo.client';
import { ExotelClient, parseExotelStatus } from './exotel.client';
import { TelephonyApiError } from './telephony-types';

/** What the tests look at in a message to the phone company. */
interface SentMessage {
  event: string;
  name?: string;
  stream_sid?: string;
  streamId?: string;
  media: { payload: string };
}

class FakeSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  sent: SentMessage[] = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as SentMessage);
  }
  close(): void {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
  push(message: Record<string, unknown>): void {
    this.emit('message', Buffer.from(JSON.stringify(message)));
  }
}

const PLIVO = { PLIVO_AUTH_ID: 'MA1', PLIVO_AUTH_TOKEN: 't', PLIVO_PHONE_NUMBER: '+918069000000' };
const EXOTEL = { EXOTEL_ACCOUNT_SID: 'a', EXOTEL_API_KEY: 'k', EXOTEL_API_TOKEN: 't', EXOTEL_CALLER_ID: '08047000000' };
const TWILIO = { TWILIO_ACCOUNT_SID: 'AC1', TWILIO_AUTH_TOKEN: 't', TWILIO_PHONE_NUMBER: '+15550001111' };
const HOST = { exotelApiHost: 'api.in.exotel.com' as const };

describe('choosing the phone company', () => {
  it('auto picks the first company with every key set: Plivo, then Exotel, then Twilio', () => {
    expect(telephonyCredentials({ telephony: 'auto', ...HOST }, { ...TWILIO, ...EXOTEL, ...PLIVO }).active).toBe(
      'plivo',
    );
    expect(telephonyCredentials({ telephony: 'auto', ...HOST }, { ...TWILIO, ...EXOTEL }).active).toBe('exotel');
    expect(telephonyCredentials({ telephony: 'auto', ...HOST }, TWILIO).active).toBe('twilio');
    // A company with a key missing does not count.
    expect(
      telephonyCredentials({ telephony: 'auto', ...HOST }, { ...PLIVO, PLIVO_AUTH_TOKEN: null }).active,
    ).toBeNull();
  });

  it('a chosen company is used only when its keys are set; another company never stands in', () => {
    expect(telephonyCredentials({ telephony: 'twilio', ...HOST }, { ...TWILIO, ...PLIVO }).active).toBe('twilio');
    expect(telephonyCredentials({ telephony: 'exotel', ...HOST }, { ...TWILIO, ...PLIVO }).active).toBeNull();
  });
});

describe('call links', () => {
  const tokens = new CallTokens('a-long-shared-secret-value');

  it('every Plivo/Exotel address carries a key for that call only, and the stream a token for it', () => {
    const links = callLinks('exotel', 'https://x.example.com', 'call-1', tokens);
    for (const url of [links.answerUrl, links.statusUrl]) {
      const u = new URL(url);
      expect(u.searchParams.get('callId')).toBe('call-1');
      expect(tokens.isCallKey('call-1', u.searchParams.get('key') ?? undefined)).toBe(true);
      expect(tokens.isCallKey('call-2', u.searchParams.get('key') ?? undefined)).toBe(false);
    }
    const stream = new URL(links.streamUrl);
    expect(`${stream.protocol}//${stream.host}${stream.pathname}`).toBe(
      'wss://x.example.com/api/ai-calling/stream/exotel',
    );
    expect(tokens.verify(stream.searchParams.get('token') ?? undefined)).toBe('call-1');
    // Exotel allows at most 256 characters of query on the stream address.
    expect(stream.search.length).toBeLessThanOrEqual(256);
  });
});

describe('Plivo', () => {
  it('answer XML escapes the stream address', () => {
    expect(plivoStreamXml('wss://h/p?token=a&b')).toContain('>wss://h/p?token=a&amp;b</Stream>');
  });

  it('reads callbacks in the dialer vocabulary', () => {
    expect(parsePlivoStatus({ CallUUID: 'u', CallStatus: 'ringing' })).toMatchObject({ sid: 'u', status: 'ringing' });
    expect(parsePlivoStatus({ CallStatus: 'timeout' }).status).toBe('no-answer');
    expect(parsePlivoStatus({ CallStatus: 'cancel' }).status).toBe('canceled');
    expect(parsePlivoStatus({ CallStatus: 'completed', Duration: '42', HangupCauseName: 'Normal Hangup' })).toEqual({
      sid: undefined,
      status: 'completed',
      duration: 42,
      error: undefined,
    });
    expect(parsePlivoStatus({ CallStatus: 'failed', HangupCauseName: 'Violates Media Anchoring' }).error).toBe(
      'Plivo: Violates Media Anchoring',
    );
    expect(parsePlivoStatus({ CallStatus: 'weird' }).status).toBe('');
  });

  it('never sends a hang-up without a call id (that would end every call on the account)', async () => {
    const fetchMock = jest.spyOn(global, 'fetch');
    const client = new PlivoClient({ authId: 'MA1', authToken: 't', fromNumber: '91800' });
    await expect(client.hangup(' ')).rejects.toBeInstanceOf(TelephonyApiError);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
  });

  it('a call no longer live is read from its record', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(new Response('{"error":"not found"}', { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ hangup_cause_name: 'Busy Line', call_duration: 0 })));
    const client = new PlivoClient({ authId: 'MA1', authToken: 't', fromNumber: '91800' });
    expect(await client.getCall('u1')).toEqual({ status: 'busy', duration: 0 });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.plivo.com/v1/Account/MA1/Call/u1/?status=live');
    fetchMock.mockRestore();
  });

  it('the stream: start, caller audio, played checkpoints, and agent audio in 200 ms pieces', () => {
    const ws = new FakeSocket();
    const t = new PlivoTransport(ws as unknown as WebSocket);
    const events: unknown[] = [];
    t.on('start', e => events.push(['start', e]));
    t.on('audio', (a: Buffer) => events.push(['audio', a.length]));
    t.on('mark', n => events.push(['mark', n]));
    t.on('close', () => events.push(['close']));

    ws.push({ event: 'start', start: { callId: 'CU1', streamId: 'S1' } });
    ws.push({ event: 'media', media: { track: 'inbound', payload: Buffer.alloc(160).toString('base64') } });
    ws.push({ event: 'playedStream', streamId: 'S1', name: 'm1' });
    t.playAudio(Buffer.alloc(2000, 1));
    t.mark('m2');
    t.clearAudio();
    ws.close();

    expect(events).toEqual([['start', { callSid: 'CU1' }], ['audio', 160], ['mark', 'm1'], ['close']]);
    expect(ws.sent.map(m => m.event)).toEqual(['playAudio', 'playAudio', 'checkpoint', 'clearAudio']);
    expect(ws.sent[0].media).toMatchObject({ contentType: 'audio/x-mulaw', sampleRate: 8000 });
    expect(Buffer.from(ws.sent[0].media.payload, 'base64').length).toBe(1600);
    expect(ws.sent[2]).toEqual({ event: 'checkpoint', streamId: 'S1', name: 'm2' });
  });
});

describe('Exotel', () => {
  it('reads callbacks in the dialer vocabulary', () => {
    expect(parseExotelStatus({ CallSid: 'c', EventType: 'ringing', Status: 'ringing' }).status).toBe('ringing');
    expect(parseExotelStatus({ EventType: 'answered', Status: 'in-progress' }).status).toBe('in-progress');
    expect(parseExotelStatus({ EventType: 'terminal', Status: 'busy', ConversationDuration: 0 })).toEqual({
      sid: undefined,
      status: 'busy',
      duration: 0,
    });
    expect(parseExotelStatus({ Status: 'completed', ConversationDuration: '31' }).duration).toBe(31);
    expect(parseExotelStatus({ Status: 'unknown' }).status).toBe('');
  });

  it('an account without AgentStream says how to fix it', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ RestException: { Message: 'Forbidden' } }), { status: 403 }));
    const client = new ExotelClient({
      accountSid: 'a',
      apiKey: 'k',
      apiToken: 't',
      callerId: '0',
      apiHost: 'api.exotel.com',
    });
    await expect(
      client.createCall({ to: '+91', links: { answerUrl: '', statusUrl: '', streamUrl: '' } }),
    ).rejects.toThrow(/enable Connect Voice AI/);
    fetchMock.mockRestore();
  });

  it('mu-law and 16-bit PCM convert both ways', () => {
    // 0x7f and 0xff are both zero in mu-law; zero comes back as 0xff.
    const mulaw = Buffer.from([0xff, 0x00, 0x80, 0x7e, 0x10]);
    const pcm = mulawToPcm16(mulaw);
    expect(pcm.length).toBe(10);
    expect(pcm16ToMulaw(pcm)).toEqual(mulaw);
  });

  it('the stream: PCM caller audio, agent audio in whole 100 ms frames, tail padded at a mark', () => {
    const ws = new FakeSocket();
    const t = new ExotelTransport(ws as unknown as WebSocket);
    const events: unknown[] = [];
    t.on('start', e => events.push(['start', e]));
    t.on('audio', (a: Buffer) => events.push(['audio', a.length]));
    t.on('mark', n => events.push(['mark', n]));
    t.on('close', () => events.push(['close']));

    ws.push({ event: 'connected' });
    ws.push({
      event: 'start',
      stream_sid: 'MZ1',
      start: {
        stream_sid: 'MZ1',
        call_sid: 'CA1',
        custom_parameters: { token: 'tok' },
        media_format: { encoding: 'raw' },
      },
    });
    ws.push({ event: 'media', stream_sid: 'MZ1', media: { payload: Buffer.alloc(320).toString('base64') } });

    t.playAudio(Buffer.alloc(2000, 0xff)); // 4000 bytes of PCM: one full frame, 800 bytes waiting
    expect(ws.sent.length).toBe(1);
    t.mark('m1');
    ws.push({ event: 'mark', stream_sid: 'MZ1', mark: { name: 'm1' } });
    t.playAudio(Buffer.alloc(100, 0xff));
    t.clearAudio(); // the waiting tail is dropped, not played after the clear
    ws.push({ event: 'stop', stop: { reason: 'callended' } });

    expect(events).toEqual([['start', { callSid: 'CA1', token: 'tok' }], ['audio', 160], ['mark', 'm1'], ['close']]);
    const sizes = ws.sent.filter(m => m.event === 'media').map(m => Buffer.from(m.media.payload, 'base64').length);
    expect(sizes).toEqual([3200, 3200]);
    expect(ws.sent.map(m => m.event)).toEqual(['media', 'media', 'mark', 'clear']);
    expect(ws.sent.every(m => m.stream_sid === 'MZ1')).toBe(true);
  });
});
