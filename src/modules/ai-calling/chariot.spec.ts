import { ChariotStt, MulawTo16k, PcmToMulaw8k, linearToMulaw, mulawToLinear } from './chariot';
import { speechFactoryFor } from './speech-router';
import { DEFAULT_PROVIDERS, sanitizeProviders } from './provider-settings';

jest.mock('ws', () => {
  const { EventEmitter } = jest.requireActual<typeof import('events')>('events');
  class FakeWs extends EventEmitter {
    static OPEN = 1;
    static CLOSING = 2;
    readyState = 0;
    send = jest.fn();
    close = jest.fn();
  }
  return { __esModule: true, default: FakeWs };
});

describe('chariot audio conversion', () => {
  it('mu-law round-trips within quantisation error', () => {
    for (const s of [0, 100, -100, 1000, -5000, 20000, -32000]) {
      expect(Math.abs(mulawToLinear(linearToMulaw(s)) - s)).toBeLessThanOrEqual(Math.max(8, Math.abs(s) * 0.07));
    }
  });

  it('upsamples 8 kHz mu-law to twice as many 16-bit samples', () => {
    expect(new MulawTo16k().push(Buffer.alloc(160, 0xff)).length).toBe(640);
  });

  it('downsamples 44.1 kHz PCM to 8 kHz across split chunks', () => {
    const enc = new PcmToMulaw8k(44100);
    const second = Buffer.alloc(44100 * 2);
    // An odd split must not lose or shift samples.
    const out = Buffer.concat([enc.push(second.subarray(0, 1001)), enc.push(second.subarray(1001))]);
    // The filter holds back half its length (31 source samples, about 6 output samples) until more audio arrives.
    expect(out.length).toBeGreaterThanOrEqual(7990);
    expect(out.length).toBeLessThanOrEqual(8000);
  });

  /** RMS of the 8 kHz output for a one-second sine at `hz`, fed in 4 KB chunks. */
  const rmsAfterResample = (hz: number): number => {
    const enc = new PcmToMulaw8k(44100);
    const pcm = Buffer.alloc(44100 * 2);
    for (let i = 0; i < 44100; i++)
      pcm.writeInt16LE(Math.round(10000 * Math.sin((2 * Math.PI * hz * i) / 44100)), i * 2);
    const parts: Buffer[] = [];
    for (let i = 0; i < pcm.length; i += 4096) parts.push(enc.push(pcm.subarray(i, i + 4096)));
    const out = Buffer.concat(parts).subarray(100); // skip the filter's start-up
    let sum = 0;
    for (const b of out) sum += mulawToLinear(b) ** 2;
    return Math.sqrt(sum / out.length);
  };

  it('keeps speech-band tones and removes tones that would alias', () => {
    expect(rmsAfterResample(1000)).toBeGreaterThan(6500); // 10000 / sqrt(2) ≈ 7071
    expect(rmsAfterResample(6000)).toBeLessThan(100); // a box filter lets this through as a 2 kHz whine
  });
});

describe('ChariotStt messages', () => {
  it('maps VAD and committed text to the shared speech events', () => {
    const stt = new ChariotStt({ apiKey: 'k' });
    const events: string[] = [];
    stt.on('speech_start', () => events.push('start'));
    stt.on('final', (f: { text: string }) => events.push(`final:${f.text}`));
    stt.on('speech_end', () => events.push('end'));
    stt.onMessage(JSON.stringify({ type: 'input_audio_buffer.speech_started' }));
    stt.onMessage(JSON.stringify({ type: 'transcript.delta', text: 'કેમ' }));
    stt.onMessage(JSON.stringify({ type: 'transcript.committed', text: ' કેમ છો ' }));
    expect(events).toEqual(['start', 'final:કેમ છો', 'end']);
  });
});

describe('Chariot provider settings', () => {
  it('accepts chariot for speech and keeps the voice id', () => {
    const cfg = sanitizeProviders({ stt: 'chariot', ttsGujarati: 'chariot', chariotVoiceId: ' v1 ' });
    expect(cfg).toMatchObject({ stt: 'chariot', ttsGujarati: 'chariot', chariotVoiceId: 'v1' });
  });

  it('routes to Chariot only when its key is present', () => {
    const cfg = { ...DEFAULT_PROVIDERS, stt: 'chariot' as const };
    const withKey = speechFactoryFor(cfg, { sarvam: 's', deepgram: null, elevenlabs: null, chariot: 'c' });
    expect(withKey.stt({ apiKey: '' })).toBeInstanceOf(ChariotStt);
    const warn = jest.fn();
    const noKey = speechFactoryFor(cfg, { sarvam: 's', deepgram: null, elevenlabs: null }, warn);
    expect(noKey.stt({ apiKey: '' })).not.toBeInstanceOf(ChariotStt);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Chariot'));
  });
});
