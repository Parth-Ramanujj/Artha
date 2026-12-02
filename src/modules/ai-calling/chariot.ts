import { EventEmitter } from 'events';
import WebSocket from 'ws';
import type { FinalTranscript, SttOptions, SttStream, TtsOptions, TtsStream, VoiceStyle } from './sarvam';
import { wsText } from './sarvam';
import { aiCallingLog } from './ai-calling-log.service';

const CHARIOT_WS = 'wss://api.chariot.in/v1';
/** Chariot TTS sends raw 16-bit PCM at this rate; calls need 8 kHz mu-law. */
const TTS_RATE = 44_100;
const MAX_RECONNECTS = 3;
/** Quiet time after the last audio before the queued sentences count as spoken. */
const SPOKEN_QUIET_MS = 500;

/** G.711 mu-law byte to 16-bit linear. */
export function mulawToLinear(byte: number): number {
  const u = ~byte & 0xff;
  const exponent = (u >> 4) & 0x07;
  const magnitude = ((((u & 0x0f) << 3) + 0x84) << exponent) - 0x84;
  return u & 0x80 ? -magnitude : magnitude;
}

/** 16-bit linear to G.711 mu-law byte. */
export function linearToMulaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  let s = Math.min(Math.abs(sample), 32635) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  s = ~(sign | (exponent << 4) | mantissa) & 0xff;
  return s;
}

/** 8 kHz mu-law (phone audio) to 16 kHz 16-bit PCM (what Chariot ASR takes), midpoint-interpolated. */
export class MulawTo16k {
  private prev = 0;
  push(mulaw: Buffer): Buffer {
    const out = Buffer.alloc(mulaw.length * 4);
    for (let i = 0; i < mulaw.length; i++) {
      const s = mulawToLinear(mulaw[i]);
      out.writeInt16LE((this.prev + s) >> 1, i * 4);
      out.writeInt16LE(s, i * 4 + 2);
      this.prev = s;
    }
    return out;
  }
}

/** Blackman-windowed sinc low-pass taps, unity gain at DC. */
function lowPassTaps(sourceRate: number, cutoffHz: number, count: number): Float64Array {
  const taps = new Float64Array(count);
  const fc = cutoffHz / sourceRate;
  const mid = (count - 1) / 2;
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const x = i - mid;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (count - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (count - 1));
    taps[i] = sinc * w;
    sum += taps[i];
  }
  return taps.map(t => t / sum);
}

/**
 * Streaming 16-bit PCM to 8 kHz mu-law: a 3.4 kHz FIR low-pass (phone band, no aliasing) evaluated only at the
 * output instants, linearly interpolated between neighbouring source samples.
 */
export class PcmToMulaw8k {
  private readonly taps: Float64Array;
  private readonly half: number;
  private readonly step: number;
  private rest = Buffer.alloc(0);
  /** Source samples kept for the filter; samples[0] has global index `base`. */
  private samples: number[];
  private base: number;
  /** Global source position of the next output sample. */
  private t = 0;

  constructor(sourceRate: number) {
    this.step = sourceRate / 8000;
    this.taps = lowPassTaps(sourceRate, 3400, 63);
    this.half = (this.taps.length - 1) / 2;
    this.samples = new Array<number>(this.half).fill(0); // silence before the first sample
    this.base = -this.half;
  }

  private filtered(k: number): number {
    let acc = 0;
    const start = k - this.half - this.base;
    for (let j = 0; j < this.taps.length; j++) acc += this.taps[j] * this.samples[start + j];
    return acc;
  }

  push(chunk: Buffer): Buffer {
    const buf = this.rest.length ? Buffer.concat([this.rest, chunk]) : chunk;
    const whole = buf.length - (buf.length % 2);
    this.rest = Buffer.from(buf.subarray(whole));
    for (let i = 0; i < whole; i += 2) this.samples.push(buf.readInt16LE(i));
    const end = this.base + this.samples.length; // one past the last known sample
    const out: number[] = [];
    while (Math.floor(this.t) + 1 + this.half < end) {
      const k = Math.floor(this.t);
      const frac = this.t - k;
      const value = this.filtered(k) * (1 - frac) + this.filtered(k + 1) * frac;
      out.push(linearToMulaw(Math.max(-32768, Math.min(32767, Math.round(value)))));
      this.t += this.step;
    }
    const drop = Math.floor(this.t) - this.half - this.base;
    if (drop > 0) {
      this.samples = this.samples.slice(drop);
      this.base += drop;
    }
    return Buffer.from(out);
  }
}

function errorFrom(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/**
 * Chariot realtime speech recognition. Same events as the Sarvam stream: speech_start, speech_end,
 * final (one per utterance, from Chariot's VAD "committed" text) and error.
 *
 * shortcut: language is always auto-detect ("none"), the only value Chariot's example shows; pass a fixed
 * language once its accepted codes are confirmed.
 */
export class ChariotStt extends EventEmitter implements SttStream {
  private ws!: WebSocket;
  private ready = false;
  private closed = false;
  private reconnects = 0;
  private readonly pending: Buffer[] = [];
  private readonly upsampler = new MulawTo16k();

  constructor(private readonly options: SttOptions) {
    super();
    this.connect();
  }

  private connect(): void {
    const params = new URLSearchParams({ model_type: 'chariot-1-asr-realtime', language: 'none' });
    const ws = new WebSocket(`${CHARIOT_WS}/asr/ws?${params}`, {
      headers: { 'chariotai-api-key': this.options.apiKey },
    });
    this.ws = ws;
    this.ready = false;
    ws.on('message', raw => this.onMessage(wsText(raw)));
    ws.on('unexpected-response', (_req, res) =>
      this.fail(`Chariot speech-to-text refused the connection (HTTP ${res.statusCode})`),
    );
    ws.on('error', err => aiCallingLog.warn('stt', `Chariot speech-to-text socket error: ${errorFrom(err).message}`));
    ws.on('close', () => {
      if (ws !== this.ws || this.closed) return;
      if (this.reconnects++ < MAX_RECONNECTS) return this.connect();
      this.fail('Chariot speech-to-text connection closed');
    });
  }

  private fail(message: string): void {
    if (this.closed) return;
    this.closed = true;
    aiCallingLog.error('stt', message);
    this.emit('error', new Error(message));
  }

  /** Handles one server message (public for tests). */
  onMessage(raw: string): void {
    let msg: { type?: string; text?: string; message?: string };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    switch (msg.type) {
      case 'session.started':
        this.ready = true;
        for (const chunk of this.pending.splice(0)) this.ws.send(chunk);
        return;
      case 'input_audio_buffer.speech_started':
        this.emit('speech_start');
        return;
      case 'transcript.committed':
      case 'transcript.done': {
        this.reconnects = 0; // a socket doing real work again: earlier drops do not count towards giving up
        const text = (msg.text ?? '').trim();
        if (text) this.emit('final', { text, language: this.options.languageCode } satisfies FinalTranscript);
        this.emit('speech_end');
        return;
      }
      case 'error':
        this.fail(`Chariot speech-to-text: ${msg.message ?? 'error'}`);
        return;
      default:
        return;
    }
  }

  send(audio: Buffer): void {
    if (this.closed) return;
    const pcm = this.upsampler.push(audio);
    if (this.ready && this.ws.readyState === WebSocket.OPEN) this.ws.send(pcm);
    else this.pending.push(pcm);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: 'input.done' }));
    this.ws.close();
  }
}

/**
 * Chariot streaming text-to-speech. Same contract as the Sarvam stream: say() queues a sentence, 'audio' carries
 * 8 kHz mu-law, 'spoken' fires once the queued sentences are out, 'error' reports a failure.
 *
 * shortcut: Chariot reports per-sentence "audio.done" but not "all flushed text done", so 'spoken' fires after a
 * quiet period. setStyle() is a no-op: Chariot's docs show no pace control.
 */
export class ChariotTts extends EventEmitter implements TtsStream {
  private ws!: WebSocket;
  private open = false;
  private closed = false;
  private hasErrored = false;
  private awaiting = 0;
  private quiet?: NodeJS.Timeout;
  private readonly queued: string[] = [];
  private encoder = new PcmToMulaw8k(TTS_RATE);

  constructor(private readonly options: { apiKey: string; voiceId: string }) {
    super();
    this.connect();
  }

  private connect(): void {
    const params = new URLSearchParams({
      voice_id: this.options.voiceId,
      model_type: 'chariot-v0',
      response_format: 'pcm',
      split_granularity: 'sentence',
      api_key: this.options.apiKey,
    });
    const ws = new WebSocket(`${CHARIOT_WS}/tts/ws?${params}`);
    this.ws = ws;
    this.open = false;
    this.encoder = new PcmToMulaw8k(TTS_RATE);
    ws.on('open', () => {
      if (ws !== this.ws) return;
      this.open = true;
      for (const text of this.queued.splice(0)) this.sendText(text);
    });
    ws.on('message', (raw, isBinary) => {
      if (ws !== this.ws) return; // a socket replaced by reset()
      if (isBinary) {
        const audio = this.encoder.push(Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw as Buffer));
        if (audio.length) this.emit('audio', audio);
        this.armSpoken();
        return;
      }
      this.onMessage(wsText(raw));
    });
    ws.on('unexpected-response', (_req, res) => {
      if (ws !== this.ws) return;
      this.fail(
        `Chariot text-to-speech refused the connection (HTTP ${res.statusCode}). Check CHARIOT_API_KEY and the voice id.`,
      );
    });
    ws.on('error', err => {
      if (ws === this.ws) this.fail(`Chariot text-to-speech socket error: ${errorFrom(err).message}`);
    });
    ws.on('close', () => {
      if (ws !== this.ws || this.closed) return;
      this.open = false;
      // An idle socket the server closed is reopened on the next say(); one closed mid-sentence is a failure.
      if (this.awaiting > 0) this.fail('Chariot text-to-speech connection closed mid-sentence');
    });
  }

  private onMessage(raw: string): void {
    let msg: { type?: string; code?: string; message?: string };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    if (msg.type === 'audio.done') this.armSpoken();
    else if (msg.type === 'error') this.fail(`Chariot text-to-speech: ${msg.message ?? msg.code ?? 'error'}`);
  }

  private fail(message: string): void {
    if (this.hasErrored) return;
    this.hasErrored = true;
    aiCallingLog.error('tts', message, { details: { voiceId: this.options.voiceId } });
    this.emit('error', new Error(message));
  }

  private armSpoken(): void {
    if (this.awaiting === 0) return;
    if (this.quiet) clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      this.awaiting = 0;
      this.emit('spoken');
    }, SPOKEN_QUIET_MS);
  }

  private sendText(text: string): void {
    this.ws.send(JSON.stringify({ type: 'input.text', text }));
    this.ws.send(JSON.stringify({ type: 'input.flush' }));
  }

  say(text: string): void {
    const clean = text.trim();
    if (!clean || this.closed) return;
    this.awaiting++;
    if (this.open) return this.sendText(clean);
    this.queued.push(clean);
    if (this.ws.readyState >= WebSocket.CLOSING) this.connect();
  }

  setStyle(_style: VoiceStyle): void {
    // Chariot exposes no pace or expressiveness control.
  }

  /** Barge-in: drop queued speech and open a fresh socket so the old audio never plays. */
  reset(): void {
    if (this.quiet) clearTimeout(this.quiet);
    this.queued.length = 0;
    this.awaiting = 0;
    if (this.closed) return;
    const old = this.ws;
    this.connect();
    old.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.quiet) clearTimeout(this.quiet);
    if (this.open) this.ws.send(JSON.stringify({ type: 'input.done' }));
    this.ws.close();
  }
}

export function chariotTts(opts: TtsOptions, voiceId: string): TtsStream {
  return new ChariotTts({ apiKey: opts.apiKey, voiceId });
}
