import { EventEmitter } from 'events';
import { sarvamSpeech } from './sarvam';

interface Socket extends EventEmitter {
  readyState: number;
  send: jest.Mock<void, [string]>;
  close: jest.Mock;
}
const mockSockets: Socket[] = [];

jest.mock('ws', () => {
  const { EventEmitter: Emitter } = jest.requireActual<typeof import('events')>('events');
  class FakeWs extends Emitter {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = 0;
    send = jest.fn();
    close = jest.fn();
    constructor() {
      super();
      mockSockets.push(this);
    }
  }
  return { __esModule: true, default: FakeWs };
});

const last = () => mockSockets[mockSockets.length - 1];
const open = () => {
  last().readyState = 1;
  last().emit('open');
};
const receive = (message: object) => last().emit('message', Buffer.from(JSON.stringify(message)));
const sent = (socket: Socket) => socket.send.mock.calls.map(([raw]) => JSON.parse(raw) as Record<string, unknown>);

beforeEach(() => {
  mockSockets.length = 0;
});

describe('Sarvam speech to text', () => {
  const start = () => {
    const stt = sarvamSpeech.stt({ apiKey: 'k' });
    const errors: string[] = [];
    stt.on('error', (err: Error) => errors.push(err.message));
    return { stt, errors };
  };

  it('keeps audio from before the connection opened, and reports what was said', () => {
    const { stt } = start();
    const heard: unknown[] = [];
    stt.on('final', t => heard.push(t));
    stt.send(Buffer.from('a'));
    expect(last().send).not.toHaveBeenCalled();
    open();
    stt.send(Buffer.from('b'));
    expect(sent(last()).map(m => Buffer.from(m.audio as string, 'base64').toString())).toEqual(['a', 'b']);
    last().emit('message', Buffer.from('not json'));
    receive({ event: 'transcript.final', text: ' હા ', language: 'gu-IN', language_confidence: 0.9 });
    expect(heard).toEqual([{ text: 'હા', language: 'gu-IN', confidence: 0.9 }]);
    stt.close();
  });

  it('opens a dropped connection again, and gives up with the reason after three more', () => {
    const { stt, errors } = start();
    for (let i = 0; i < 3; i++) last().emit('close');
    expect(mockSockets).toHaveLength(4);
    expect(errors).toEqual([]);
    last().emit('error', new Error('network gone'));
    last().emit('close');
    expect(mockSockets).toHaveLength(4);
    expect(errors).toEqual(['Sarvam speech-to-text connection closed: network gone']);
    stt.close();
  });

  it('does not count old drops once the connection works again', () => {
    const { stt, errors } = start();
    for (let i = 0; i < 6; i++) {
      open();
      receive({ event: 'vad.speech_start' });
      last().emit('close');
    }
    expect(errors).toEqual([]);
    stt.close();
  });

  it('reports a refused key at once, and stays quiet after close', () => {
    const { errors } = start();
    last().emit('unexpected-response', {}, { statusCode: 403 });
    last().emit('close');
    expect(errors).toEqual(['Sarvam speech-to-text refused the connection (HTTP 403)']);
    const second = start();
    second.stt.close();
    last().emit('close');
    expect(second.errors).toEqual([]);
    expect(mockSockets).toHaveLength(2);
  });
});

describe('Sarvam text to speech', () => {
  const start = () => {
    const tts = sarvamSpeech.tts({ apiKey: 'k', languageCode: 'gu-IN', speaker: 'pooja' });
    const events: string[] = [];
    tts.on('audio', (audio: Buffer) => events.push(audio.toString()));
    tts.on('spoken', () => events.push('spoken'));
    tts.on('error', (err: Error) => events.push(err.message));
    return { tts, events };
  };
  const audio = (text: string) => receive({ type: 'audio', data: { audio: Buffer.from(text).toString('base64') } });
  const final = () => receive({ type: 'event', data: { event_type: 'final' } });

  it('sends the voice first, then waiting sentences, and is done when all of them were voiced', () => {
    const { tts, events } = start();
    tts.say('one');
    tts.say('two');
    open();
    expect(sent(last()).map(m => m.type)).toEqual(['config', 'text', 'flush', 'text', 'flush']);
    expect(sent(last())[0]).toMatchObject({ data: { speaker: 'pooja_gu_customer', output_audio_codec: 'mulaw' } });
    audio('A');
    final();
    audio('B');
    final();
    expect(events).toEqual(['A', 'B', 'spoken']);
    tts.close();
  });

  it('never plays audio of a sentence the customer interrupted', () => {
    const { tts, events } = start();
    open();
    tts.say('one');
    const old = last();
    tts.reset();
    old.emit('message', Buffer.from(JSON.stringify({ type: 'audio', data: { audio: 'QQ==' } })));
    expect(events).toEqual([]);
    expect(last()).not.toBe(old);
    tts.close();
  });

  it('carries on after a dropped connection instead of waiting forever for the lost sentence', () => {
    const { tts, events } = start();
    open();
    tts.say('one');
    last().emit('close');
    expect(events).toEqual(['spoken']);
    open();
    tts.say('two');
    expect(sent(last()).some(m => (m.data as { text?: string } | undefined)?.text === 'two')).toBe(true);
    tts.close();
  });

  it('reports an engine error', () => {
    const { tts, events } = start();
    open();
    receive({ type: 'error', data: { message: 'no credits' } });
    expect(events).toEqual(['Sarvam text-to-speech: no credits']);
    tts.close();
  });
});
