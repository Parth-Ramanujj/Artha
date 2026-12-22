import { EventEmitter } from 'events';

jest.mock('ws', () => {
  const { EventEmitter: Emitter } = jest.requireActual<{ EventEmitter: typeof EventEmitter }>('events');
  class FakeSocket extends Emitter {
    static OPEN = 1;
    readyState = 0;
    sent: unknown[] = [];
    closed = false;
    constructor(
      public url: string,
      public options?: unknown,
    ) {
      super();
      FakeSocket.created.push(this);
    }
    static created: FakeSocket[] = [];
    send(data: unknown) {
      this.sent.push(data);
    }
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }
  return { __esModule: true, default: FakeSocket };
});

import WebSocket from 'ws';
import { DeepgramStt } from './deepgram-stt';
import { ElevenTts } from './elevenlabs-tts';
import {
  agentOverrides,
  DEFAULT_PROVIDERS,
  effectiveEngines,
  hasGroqEnvKey,
  sanitizeProviders,
  SECRET_NAMES,
  ttsProviderFor,
  type ProviderConfig,
  type SecretName,
} from './provider-settings';
import { openAiCompatibleStream, ResilientTtsStream, speechFactoryFor } from './speech-router';
import type { TtsStream } from './sarvam';

type Fake = EventEmitter & { url: string; options?: unknown; sent: unknown[]; readyState: number; closed: boolean };
const sockets = () => (WebSocket as unknown as { created: Fake[] }).created;
const last = (): Fake => sockets()[sockets().length - 1];

describe('what the global settings decide for every agent', () => {
  it('names the voices and model in force while the global override is on, and nothing while it is off', () => {
    expect(agentOverrides(DEFAULT_PROVIDERS)).toEqual({
      gujaratiVoice: 'pooja_gu_customer',
      hindiVoice: 'ritu_hi_customer_warm',
      model: 'openai/gpt-oss-120b',
    });
    expect(
      agentOverrides({ ...DEFAULT_PROVIDERS, ttsHindi: 'elevenlabs', llm: 'openai-compatible', llmModel: 'm1' }),
    ).toMatchObject({ hindiVoice: 'elevenlabs', model: 'm1' });
    expect(agentOverrides({ ...DEFAULT_PROVIDERS, overrideAgentSettings: false })).toEqual({});
  });
});

describe('provider settings', () => {
  it('keeps only known values and falls back to the default for anything else', () => {
    const out = sanitizeProviders({
      stt: 'deepgram',
      ttsHindi: 'nonsense',
      llm: 'groq',
      elevenVoiceId: '  abc  ',
      sarvamGujaratiVoice: 'pooja_gu_conversational',
      sarvamHindiVoice: 'aparna_hi_customer',
      groqModel: 'openai/gpt-oss-20b',
    });
    expect(out.stt).toBe('deepgram');
    expect(out.ttsHindi).toBe(DEFAULT_PROVIDERS.ttsHindi);
    expect(out.elevenVoiceId).toBe('abc');
    expect(out.sarvamGujaratiVoice).toBe('pooja_gu_conversational');
    expect(out.sarvamHindiVoice).toBe('aparna_hi_customer');
    expect(out.groqModel).toBe('openai/gpt-oss-20b');
    // Groq took this model down; a saved setting naming it moves to the default.
    expect(sanitizeProviders({ groqModel: 'llama-3.3-70b-versatile' }).groqModel).toBe('openai/gpt-oss-120b');
    expect(out.overrideAgentSettings).toBe(DEFAULT_PROVIDERS.overrideAgentSettings);

    const outOff = sanitizeProviders({ overrideAgentSettings: false });
    expect(outOff.overrideAgentSettings).toBe(false);
    const outOn = sanitizeProviders({ overrideAgentSettings: true });
    expect(outOn.overrideAgentSettings).toBe(true);
  });

  it('picks the engine per language and sends unknown languages to Sarvam', () => {
    const cfg = { ...DEFAULT_PROVIDERS, ttsHindi: 'elevenlabs' as const, ttsEnglish: 'elevenlabs' as const };
    expect(ttsProviderFor(cfg, 'hi-IN')).toBe('elevenlabs');
    expect(ttsProviderFor(cfg, 'en-IN')).toBe('elevenlabs');
    expect(ttsProviderFor(cfg, 'gu-IN')).toBe('sarvam');
    expect(ttsProviderFor(cfg, 'ta-IN')).toBe('sarvam');
  });
});

describe('Deepgram speech-to-text', () => {
  beforeEach(() => {
    sockets().length = 0;
  });

  it('joins the finals of one utterance and emits it once, at speech_final', () => {
    const stt = new DeepgramStt({ apiKey: 'k', languageCode: 'auto' });
    const finals: unknown[] = [];
    stt.on('final', f => finals.push(f));
    stt.onMessage(
      JSON.stringify({
        type: 'Results',
        is_final: true,
        speech_final: false,
        channel: { alternatives: [{ transcript: 'mane' }] },
      }),
    );
    stt.onMessage(
      JSON.stringify({
        type: 'Results',
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: 'vima levana che' }] },
      }),
    );
    expect(finals).toEqual([expect.objectContaining({ text: 'mane vima levana che' })]);
    stt.onMessage(JSON.stringify({ type: 'UtteranceEnd' }));
    expect(finals).toHaveLength(1);
  });

  it('reports the language Deepgram detected, never the "auto" placeholder', () => {
    const stt = new DeepgramStt({ apiKey: 'k', languageCode: 'auto' });
    const finals: Array<{ language?: string }> = [];
    stt.on('final', (f: { language?: string }) => finals.push(f));
    const result = (transcript: string, languages?: string[]) =>
      stt.onMessage(
        JSON.stringify({
          type: 'Results',
          is_final: true,
          speech_final: true,
          channel: { alternatives: [{ transcript, languages }] },
        }),
      );
    result('mujhe policy chahiye', ['hi']);
    result('ok');
    expect(finals.map(f => f.language)).toEqual(['hi-IN', undefined]);
    const fixed = new DeepgramStt({ apiKey: 'k', languageCode: 'gu-IN' });
    fixed.on('final', (f: { language?: string }) => finals.push(f));
    fixed.onMessage(
      JSON.stringify({
        type: 'Results',
        is_final: true,
        speech_final: true,
        channel: { alternatives: [{ transcript: 'haa' }] },
      }),
    );
    expect(finals.at(-1)?.language).toBe('gu-IN');
  });

  it('uses nova-3 multilingual for auto and the language code otherwise', () => {
    new DeepgramStt({ apiKey: 'k', languageCode: 'auto' });
    expect(last().url).toContain('model=nova-3');
    expect(last().url).toContain('language=multi');
    expect(last().url).toContain('encoding=mulaw');
    expect(last().url).toContain('sample_rate=8000');
    new DeepgramStt({ apiKey: 'k', languageCode: 'hi-IN' });
    expect(last().url).toContain('language=hi');
    expect(last().options).toMatchObject({ headers: { Authorization: 'Token k' } });
  });

  it('maps SpeechStarted and UtteranceEnd to the same events as the Sarvam stream', () => {
    const stt = new DeepgramStt({ apiKey: 'k' });
    const events: string[] = [];
    stt.on('speech_start', () => events.push('start'));
    stt.on('speech_end', () => events.push('end'));
    stt.onMessage(JSON.stringify({ type: 'SpeechStarted' }));
    stt.onMessage(JSON.stringify({ type: 'UtteranceEnd' }));
    expect(events).toEqual(['start', 'end']);
  });
});

describe('ElevenLabs text-to-speech', () => {
  beforeEach(() => {
    sockets().length = 0;
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  const open = (tts: ElevenTts) => {
    last().readyState = 1;
    last().emit('open');
    return tts;
  };

  it('sends the voice and text in the documented shapes and emits audio', () => {
    const tts = open(
      new ElevenTts({
        apiKey: 'xi',
        voiceId: 'v1',
        model: 'eleven_multilingual_v2',
        outputFormat: 'ulaw_8000',
        languageCode: 'hi-IN',
      }),
    );
    expect(last().url).toContain('/text-to-speech/v1/stream-input');
    expect(last().url).toContain('output_format=ulaw_8000');
    expect(last().options).toMatchObject({ headers: { 'xi-api-key': 'xi' } });
    const sent = last().sent.map(s => JSON.parse(String(s)) as Record<string, unknown>);
    expect(sent[0]).toMatchObject({ text: ' ', voice_settings: expect.any(Object) as unknown });

    const audio: Buffer[] = [];
    tts.on('audio', (b: Buffer) => audio.push(b));
    tts.say('namaste');
    last().emit('message', JSON.stringify({ audio: Buffer.from([1, 2, 3]).toString('base64') }));
    expect(audio[0]).toEqual(Buffer.from([1, 2, 3]));
  });

  it('reports spoken after a quiet period once audio stops', () => {
    const tts = open(
      new ElevenTts({ apiKey: 'xi', voiceId: 'v1', model: 'm', outputFormat: 'ulaw_8000', languageCode: 'hi-IN' }),
    );
    let spoken = 0;
    tts.on('spoken', () => spoken++);
    tts.say('ek');
    last().emit('message', JSON.stringify({ audio: 'AAE=' }));
    jest.advanceTimersByTime(300);
    expect(spoken).toBe(0);
    jest.advanceTimersByTime(800);
    expect(spoken).toBe(1);
  });

  it('barge-in drops the queued text and ignores audio from the old connection', () => {
    const tts = open(
      new ElevenTts({ apiKey: 'xi', voiceId: 'v1', model: 'm', outputFormat: 'ulaw_8000', languageCode: 'hi-IN' }),
    );
    const old = last();
    const audio: Buffer[] = [];
    tts.on('audio', (b: Buffer) => audio.push(b));
    tts.reset();
    expect(old.closed).toBe(true);
    old.emit('message', JSON.stringify({ audio: 'AAE=' }));
    expect(audio).toHaveLength(0);
  });

  it('reports spoken immediately when isFinal message arrives', () => {
    const tts = open(
      new ElevenTts({ apiKey: 'xi', voiceId: 'v1', model: 'm', outputFormat: 'ulaw_8000', languageCode: 'hi-IN' }),
    );
    let spoken = 0;
    tts.on('spoken', () => spoken++);
    tts.say('ek');
    last().emit('message', JSON.stringify({ isFinal: true }));
    expect(spoken).toBe(1);
  });
});

describe('speechFactoryFor router', () => {
  beforeEach(() => {
    sockets().length = 0;
  });

  it('passes elevenlabs API key to ElevenTts, not sarvam key', () => {
    const factory = speechFactoryFor(
      {
        ...DEFAULT_PROVIDERS,
        ttsGujarati: 'elevenlabs',
        elevenVoiceId: 'voice_123',
        elevenModel: 'eleven_v4_turbo',
      },
      {
        sarvam: 'sarvam-key-secret',
        deepgram: null,
        elevenlabs: 'xi-api-key-real',
      },
    );
    factory.tts({
      languageCode: 'gu-IN',
      speaker: 'pari',
      pace: 1,
      apiKey: 'sarvam-key-secret',
    });
    expect(last().options).toMatchObject({ headers: { 'xi-api-key': 'xi-api-key-real' } });
    expect(last().url).toContain('voice_123');
    expect(last().url).toContain('eleven_turbo_v2_5');
    expect(last().url).toContain('ulaw_8000');
  });

  it('falls back to Sarvam TTS when ElevenLabs emits an error', () => {
    const warnings: string[] = [];
    const factory = speechFactoryFor(
      {
        ...DEFAULT_PROVIDERS,
        ttsGujarati: 'elevenlabs',
        elevenVoiceId: 'bad_voice_id',
      },
      {
        sarvam: 'sarvam-key-secret',
        deepgram: null,
        elevenlabs: 'xi-api-key-real',
      },
      msg => warnings.push(msg),
    );
    const stream = factory.tts({
      languageCode: 'gu-IN',
      speaker: 'pari',
      apiKey: 'sarvam-key-secret',
    });
    const xiSocket = last();
    xiSocket.readyState = 1;
    xiSocket.emit('open');

    stream.say('Kem cho?');
    // ElevenLabs sends voice_id_does_not_exist
    xiSocket.emit('message', JSON.stringify({ error: 'voice_id_does_not_exist' }));

    // Fallback socket (Sarvam) should be created
    expect(xiSocket.closed).toBe(true);
    const sarvamSocket = last();
    expect(sarvamSocket).not.toBe(xiSocket);
    expect(sarvamSocket.url).toContain('sarvam.ai');
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain('ElevenLabs TTS failed');

    // Subsequent close/error on the dead ElevenLabs socket must not leak an error to stream listeners
    let errorEmitted = false;
    stream.on('error', () => {
      errorEmitted = true;
    });
    xiSocket.emit('close', 1008, Buffer.from('Invalid API key'));
    expect(errorEmitted).toBe(false);
  });

  it('normalizes legacy short Sarvam speaker names to bulbul:v4-flash persona IDs', () => {
    const { normalizeSarvamSpeaker } = jest.requireActual<typeof import('./sarvam')>('./sarvam');
    expect(normalizeSarvamSpeaker('pooja', 'gu-IN')).toBe('pooja_gu_customer');
    expect(normalizeSarvamSpeaker('ritu', 'hi-IN')).toBe('ritu_hi_customer_warm');
    expect(normalizeSarvamSpeaker('', 'gu-IN')).toBe('pooja_gu_customer');
    expect(normalizeSarvamSpeaker('bhavik_gu_conversation', 'gu-IN')).toBe('bhavik_gu_conversation');
  });
});

describe('OpenAI-compatible language model stream', () => {
  afterEach(() => jest.restoreAllMocks());

  it('reads the server-sent events and yields the text pieces', async () => {
    const body = [
      'data: {"choices":[{"delta":{"content":"Namaste"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" ji"}}]}\n\n',
      'data: [DONE]\n\n',
    ];
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of body) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, body: stream } as unknown as Response);
    const pieces: string[] = [];
    for await (const p of openAiCompatibleStream(
      { baseUrl: 'https://api.example.com/v1/', apiKey: 'k', model: 'm' },
      [],
    )) {
      pieces.push(p);
    }
    expect(pieces.join('')).toBe('Namaste ji');
    const calls = (global.fetch as unknown as jest.Mock).mock.calls as Array<[string]>;
    expect(calls[0][0]).toBe('https://api.example.com/v1/chat/completions');
  });
});

describe('ResilientTtsStream fallback', () => {
  class Voice extends EventEmitter implements TtsStream {
    said: string[] = [];
    say(text: string): void {
      this.said.push(text);
    }
    setStyle(): void {}
    reset(): void {}
    close(): void {}
  }

  it('does not say again a sentence the customer already heard part of', () => {
    const primary = new Voice();
    const fallback = new Voice();
    const tts = new ResilientTtsStream(
      primary,
      () => fallback,
      () => undefined,
    );
    tts.say('પહેલું વાક્ય.');
    tts.say('બીજું વાક્ય.');
    primary.emit('audio', Buffer.from([1]));
    primary.emit('error', new Error('quota'));
    expect(fallback.said).toEqual(['બીજું વાક્ય.']);
    // A late error from the dropped engine is ignored instead of crashing the process.
    expect(() => primary.emit('error', new Error('late'))).not.toThrow();
  });

  it('still reports the queued speech as out when nothing is left to replay', async () => {
    const primary = new Voice();
    const tts = new ResilientTtsStream(
      primary,
      () => new Voice(),
      () => undefined,
    );
    const spoken = new Promise(resolve => tts.once('spoken', resolve));
    tts.say('એક જ વાક્ય.');
    primary.emit('audio', Buffer.from([1]));
    primary.emit('error', new Error('closed'));
    await expect(spoken).resolves.toBeUndefined();
  });
});

describe('what the next call really uses', () => {
  const all = (on = true, except: SecretName[] = []) =>
    Object.fromEntries(SECRET_NAMES.map(n => [n, on && !except.includes(n)])) as Record<SecretName, boolean>;
  const cfg = (patch: Partial<ProviderConfig> = {}): ProviderConfig => ({
    ...DEFAULT_PROVIDERS,
    elevenVoiceId: 'v1',
    chariotVoiceId: 'c1',
    ...patch,
  });

  it('is all ready with defaults and every key, the phone company picked by priority', () => {
    const e = effectiveEngines(cfg(), all(), true, false);
    for (const row of [e.telephony, e.stt, e.ttsGujarati, e.ttsHindi, e.ttsEnglish, e.llm]) {
      expect(row.status).toBe('ready');
    }
    expect(e.stt.source).toBe('global');
    expect(e.telephony).toMatchObject({ engine: 'Plivo', detail: 'chosen automatically', source: 'line' });
    expect(e.ttsGujarati.detail).toBe('pooja_gu_customer');
  });

  it('with Global OFF uses Sarvam and says the chosen engine is not used', () => {
    const e = effectiveEngines(cfg({ overrideAgentSettings: false, ttsGujarati: 'elevenlabs' }), all(), true, false);
    expect(e.ttsGujarati).toMatchObject({
      engine: 'Sarvam',
      source: 'agent',
      status: 'ready',
      detail: "agent's voice",
    });
    expect(e.ttsGujarati.note).toContain('not used while Global is OFF');
    expect(e.llm).toMatchObject({ engine: 'Groq', detail: "agent's model", source: 'agent' });
  });

  it('falls back to Sarvam when the chosen speech-to-text has no key', () => {
    const e = effectiveEngines(cfg({ stt: 'deepgram' }), all(true, ['DEEPGRAM_API_KEY']), true, false);
    expect(e.stt).toMatchObject({ engine: 'Sarvam', status: 'fallback', fixKey: 'DEEPGRAM_API_KEY' });
  });

  it('is missing when neither the chosen engine nor Sarvam has a key', () => {
    const e = effectiveEngines(
      cfg({ stt: 'deepgram' }),
      all(true, ['DEEPGRAM_API_KEY', 'SARVAM_API_KEY']),
      true,
      false,
    );
    expect(e.stt.status).toBe('missing');
  });

  it('falls back without a key to add when the ElevenLabs voice id is empty', () => {
    const e = effectiveEngines(cfg({ ttsHindi: 'elevenlabs', elevenVoiceId: '' }), all(), true, false);
    expect(e.ttsHindi.status).toBe('fallback');
    expect(e.ttsHindi.fixKey).toBeUndefined();
    expect(e.ttsHindi.note).toContain('voice id empty');
  });

  it('falls back to Groq when the custom LLM key is missing', () => {
    const e = effectiveEngines(
      cfg({ llm: 'openai-compatible', llmBaseUrl: 'https://x.test/v1' }),
      all(true, ['LLM_API_KEY']),
      true,
      false,
    );
    expect(e.llm).toMatchObject({ engine: 'Groq', status: 'fallback', fixKey: 'LLM_API_KEY' });
  });

  it('names the missing key of a chosen phone company', () => {
    const e = effectiveEngines(cfg({ telephony: 'plivo' }), all(true, ['PLIVO_PHONE_NUMBER']), true, false);
    expect(e.telephony).toMatchObject({ engine: 'None', status: 'missing', fixKey: 'PLIVO_PHONE_NUMBER' });
  });

  it('picks the only company with all keys on auto', () => {
    const has = all(false);
    for (const k of [
      'EXOTEL_ACCOUNT_SID',
      'EXOTEL_API_KEY',
      'EXOTEL_API_TOKEN',
      'EXOTEL_CALLER_ID',
      'SARVAM_API_KEY',
    ] as const)
      has[k] = true;
    expect(effectiveEngines(cfg(), has, true, false).telephony).toMatchObject({
      engine: 'Exotel',
      detail: 'chosen automatically',
    });
  });

  it('uses Twilio speech recognition in Gather mode', () => {
    const e = effectiveEngines(cfg({ telephony: 'twilio' }), all(), true, true);
    expect(e.telephony.detail).toBe('Gather mode');
    expect(e.stt).toMatchObject({ engine: 'Twilio speech recognition', source: 'line' });
  });

  it('has no key to add for a missing Groq key, which lives only in the environment', () => {
    const e = effectiveEngines(cfg({ overrideAgentSettings: false }), all(), false, false);
    expect(e.llm.status).toBe('missing');
    expect(e.llm.fixKey).toBeUndefined();
  });

  it('finds Groq keys in the environment, numbered or not', () => {
    expect(hasGroqEnvKey({ GROQ_API_KEY_2: 'x' })).toBe(true);
    expect(hasGroqEnvKey({ GROQ_API_KEY: '  ' })).toBe(false);
    expect(hasGroqEnvKey({})).toBe(false);
  });
});
