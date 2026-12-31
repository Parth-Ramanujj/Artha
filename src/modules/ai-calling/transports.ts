import { EventEmitter } from 'events';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import WebSocket from 'ws';
import { CallTransport } from './call-session';
import { wsText } from './sarvam';
import { linearToMulaw, mulawToLinear } from './chariot';
import { createLogger } from '../../common/services/logger.service';

// Twilio and Plivo play what they are sent as soon as it arrives; 200 ms frames keep "clear" (barge-in) responsive.
const TWILIO_FRAME_BYTES = 1600;
// Exotel takes 100 ms to 100 KB per message, in 20 ms steps; a shorter tail plays with an audible gap.
const EXOTEL_MIN_BYTES = 3200;
const EXOTEL_STEP_BYTES = 320;
// Agent audio waiting for a full Exotel frame is sent anyway after this pause, padded with silence.
const EXOTEL_FLUSH_MS = 120;

/** Signs short-lived call ids, so only calls we placed (or test sessions we issued) can open a stream. */
export class CallTokens {
  private readonly secret: Buffer;

  /**
   * With AI_CALLING_STREAM_SECRET set, keys stay valid across restarts and between API instances.
   * Without it a random key is made per process: calls in progress are lost on restart.
   */
  constructor(configured = process.env.AI_CALLING_STREAM_SECRET?.trim() ?? '') {
    if (configured.length >= 16) {
      this.secret = createHash('sha256').update(configured).digest();
      return;
    }
    this.secret = randomBytes(32);
    createLogger('AiCallTokens').warn('AI_CALLING_STREAM_SECRET is not set; call stream keys reset on restart');
  }

  /** A key that only this server can make for a call id; put in URLs handed to Twilio for that call. */
  callKey(callId: string): string {
    return this.sign(`key.${callId}`);
  }

  isCallKey(callId: string | undefined, key: string | undefined): boolean {
    if (!callId || !key) return false;
    const expected = Buffer.from(this.callKey(callId));
    const given = Buffer.from(key);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  issue(callId: string, ttlMs = 10 * 60 * 1000): string {
    const expires = Date.now() + ttlMs;
    return `${callId}.${expires}.${this.sign(`${callId}.${expires}`)}`;
  }

  /** The call id, or null when the token is forged or expired. */
  verify(token: string | undefined): string | null {
    const [callId, expires, signature] = (token ?? '').split('.');
    if (!callId || !expires || !signature || Number(expires) < Date.now()) return null;
    const expected = Buffer.from(this.sign(`${callId}.${expires}`));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given) ? callId : null;
  }

  private sign(value: string): string {
    return createHmac('sha256', this.secret).update(value).digest('base64url');
  }
}

/** Closes with a code and reason (a bare close() reads as 1005 on both sides); 'closing' tells the gateway it was us. */
function closeSocket(transport: EventEmitter, ws: WebSocket, code: number, reason: string): void {
  if (ws.readyState === WebSocket.OPEN) transport.emit('closing', { code, reason });
  ws.close(code, reason);
}

/** What a phone company's audio stream says, after its own message format is read. */
type StreamStart = { callSid?: string; streamId?: string; token?: string; callId?: string };

/**
 * One phone call's live audio websocket. Subclasses read and write their company's message format;
 * this class does the rest the same way for all of them: start/audio/mark/close events for the call
 * session, a log line per stage of the stream (connected, start, first audio in and out, stop) so a
 * silent call shows where it stopped, and hanging up through the company's API.
 */
export abstract class PhoneStreamTransport<Message extends object = object>
  extends EventEmitter
  implements CallTransport
{
  protected readonly logger: ReturnType<typeof createLogger>;
  protected streamId?: string;
  protected callSid?: string;
  protected closed = false;
  private framesIn = 0;
  protected bytesOut = 0;
  private readonly openedAt = Date.now();

  /** endCall hangs up through the company's API; just closing the stream could leave the line open. */
  constructor(
    protected readonly ws: WebSocket,
    private readonly endCall: ((callSid: string) => Promise<void>) | undefined,
    protected readonly label: string,
  ) {
    super();
    this.logger = createLogger(`AiCall${label}Stream`);
    ws.on('message', raw => {
      let msg: unknown;
      try {
        msg = JSON.parse(wsText(raw));
      } catch {
        return;
      }
      // Read loosely: every field is optional in the message types, and the docs disagree on some types.
      if (msg && typeof msg === 'object') this.onEvent(msg as Message);
    });
    ws.on('close', () => this.onClose());
    ws.on('error', () => this.onClose());
  }

  /** One parsed message from the company. */
  protected abstract onEvent(msg: Message): void;
  abstract playAudio(mulaw: Buffer): void;
  abstract clearAudio(): void;
  abstract mark(name: string): void;

  protected started({ callSid, streamId, token, callId }: StreamStart): void {
    this.streamId = streamId;
    this.callSid = callSid;
    this.stage('start', { hasToken: Boolean(token) });
    if (!streamId) this.logger.warn(`${this.label} start event had no stream id; audio cannot be sent back`);
    this.emit('start', { callSid, token, ...(callId ? { callId } : {}) });
  }

  /** Caller audio, already 8 kHz mu-law. */
  protected heard(mulaw: Buffer): void {
    if (++this.framesIn === 1) this.stage('first caller audio');
    this.emit('audio', mulaw);
  }

  protected stopped(): void {
    this.stage('stop', { framesIn: this.framesIn, secondsOut: Math.round(this.bytesOut / 800) / 10 });
    this.onClose();
  }

  /** Counts agent audio for the logs; mu-law 8 kHz is 8,000 bytes a second. */
  protected sentAudio(mulawBytes: number): void {
    if (this.bytesOut === 0) this.stage('first agent audio');
    this.bytesOut += mulawBytes;
  }

  protected stage(name: string, extra: Record<string, unknown> = {}): void {
    this.logger.log(`${this.label} stream ${name}`, {
      callSid: this.callSid,
      streamId: this.streamId,
      msSinceOpen: Date.now() - this.openedAt,
      ...extra,
    });
  }

  protected sendJson(payload: Record<string, unknown>): void {
    if (!this.closed && this.streamId && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(payload));
  }

  hangup(code = 1000, reason = 'call ended'): void {
    if (this.closed) return;
    this.closed = true;
    if (this.callSid && this.endCall) {
      const sid = this.callSid;
      let wsClosed = false;
      const closeWs = () => {
        if (wsClosed) return;
        wsClosed = true;
        clearTimeout(timer);
        try {
          closeSocket(this, this.ws, code, reason);
        } catch {
          // ignore
        }
      };
      const timer = setTimeout(closeWs, 2500);
      timer.unref?.();
      this.endCall(sid).then(closeWs, err => {
        this.logger.warn(`Could not hang up call ${sid}: ${err instanceof Error ? err.message : String(err)}`);
        closeWs();
      });
      return;
    }
    try {
      closeSocket(this, this.ws, code, reason);
    } catch {
      // ignore
    }
  }

  private onClose(): void {
    const wasOpen = !this.closed;
    this.closed = true;
    if (wasOpen) this.emit('close');
  }
}

interface TwilioMessage {
  event?: string;
  streamSid?: string;
  start?: { streamSid?: string; callSid?: string; customParameters?: Record<string, string> };
  media?: { payload?: string; track?: string };
  mark?: { name?: string };
}

interface PlivoMessage {
  event?: string;
  streamId?: string;
  name?: string;
  start?: { callId?: string; streamId?: string };
  media?: { payload?: string; track?: string };
}

interface ExotelMessage {
  event?: string;
  stream_sid?: string;
  start?: {
    stream_sid?: string;
    call_sid?: string;
    custom_parameters?: Record<string, string>;
    media_format?: { encoding?: string };
  };
  media?: { payload?: string };
  mark?: { name?: string };
}

/** Twilio bidirectional Media Stream (mu-law 8 kHz); the call token travels as a stream parameter. */
export class TwilioTransport extends PhoneStreamTransport<TwilioMessage> {
  constructor(ws: WebSocket, endCall?: (callSid: string) => Promise<void>) {
    super(ws, endCall, 'Twilio');
  }

  protected onEvent(msg: TwilioMessage): void {
    switch (msg.event) {
      case 'connected':
        this.stage('connected');
        break;
      case 'start':
        this.started({
          streamId: msg.start?.streamSid ?? msg.streamSid,
          callSid: msg.start?.callSid,
          token: msg.start?.customParameters?.token,
          callId: msg.start?.customParameters?.callId,
        });
        break;
      case 'media':
        if (msg.media?.payload && (msg.media.track ?? 'inbound') === 'inbound') {
          this.heard(Buffer.from(msg.media.payload, 'base64'));
        }
        break;
      case 'mark':
        if (msg.mark?.name) this.emit('mark', msg.mark.name);
        break;
      case 'stop':
        this.stopped();
        break;
    }
  }

  private send(payload: Record<string, unknown>): void {
    this.sendJson({ ...payload, streamSid: this.streamId });
  }

  playAudio(mulaw: Buffer): void {
    if (mulaw.length === 0) return;
    this.sentAudio(mulaw.length);
    for (let i = 0; i < mulaw.length; i += TWILIO_FRAME_BYTES) {
      this.send({ event: 'media', media: { payload: mulaw.subarray(i, i + TWILIO_FRAME_BYTES).toString('base64') } });
    }
  }

  clearAudio(): void {
    this.send({ event: 'clear' });
  }

  mark(name: string): void {
    this.send({ event: 'mark', mark: { name } });
  }
}

/**
 * Plivo bidirectional Audio Stream (mu-law 8 kHz, set in the answer XML). Plivo sends no stop event: the
 * socket just closes. The call token comes from the stream URL, which the media gateway reads.
 * Docs: plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-reference.md
 */
export class PlivoTransport extends PhoneStreamTransport<PlivoMessage> {
  constructor(ws: WebSocket, endCall?: (callSid: string) => Promise<void>) {
    super(ws, endCall, 'Plivo');
  }

  protected onEvent(msg: PlivoMessage): void {
    switch (msg.event) {
      case 'start':
        this.started({ streamId: msg.start?.streamId ?? msg.streamId, callSid: msg.start?.callId });
        break;
      case 'media':
        if (msg.media?.payload && (msg.media.track ?? 'inbound') === 'inbound') {
          this.heard(Buffer.from(msg.media.payload, 'base64'));
        }
        break;
      case 'playedStream':
        if (msg.name) this.emit('mark', msg.name);
        break;
    }
  }

  playAudio(mulaw: Buffer): void {
    if (mulaw.length === 0) return;
    this.sentAudio(mulaw.length);
    for (let i = 0; i < mulaw.length; i += TWILIO_FRAME_BYTES) {
      this.sendJson({
        event: 'playAudio',
        media: {
          contentType: 'audio/x-mulaw',
          sampleRate: 8000,
          payload: mulaw.subarray(i, i + TWILIO_FRAME_BYTES).toString('base64'),
        },
      });
    }
  }

  clearAudio(): void {
    this.sendJson({ event: 'clearAudio', streamId: this.streamId });
  }

  mark(name: string): void {
    this.sendJson({ event: 'checkpoint', streamId: this.streamId, name });
  }
}

/** 8 kHz mu-law to 16-bit little-endian PCM, and back: Exotel streams raw PCM. */
export function mulawToPcm16(mulaw: Buffer): Buffer {
  const out = Buffer.alloc(mulaw.length * 2);
  for (let i = 0; i < mulaw.length; i++) out.writeInt16LE(mulawToLinear(mulaw[i]), i * 2);
  return out;
}

export function pcm16ToMulaw(pcm: Buffer): Buffer {
  const out = Buffer.alloc(pcm.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = linearToMulaw(pcm.readInt16LE(i * 2));
  return out;
}

/**
 * Exotel AgentStream, bidirectional (raw 16-bit PCM at 8 kHz unless the stream says mu-law). Outgoing audio
 * is sent in whole 100 ms frames; the tail is padded with silence and sent at a mark or after a short pause.
 * Exotel has no hang-up request for these calls: closing the socket ends the call.
 * Docs: developer.exotel.com/docs/agentstream/websocket-protocol.md
 */
export class ExotelTransport extends PhoneStreamTransport<ExotelMessage> {
  private mulawStream = false;
  private pending = Buffer.alloc(0);
  private flushTimer?: NodeJS.Timeout;

  constructor(ws: WebSocket) {
    super(ws, undefined, 'Exotel');
    this.once('close', () => clearTimeout(this.flushTimer));
  }

  protected onEvent(msg: ExotelMessage): void {
    switch (msg.event) {
      case 'connected':
        this.stage('connected');
        break;
      case 'start':
        this.mulawStream = /law/i.test(String(msg.start?.media_format?.encoding ?? ''));
        this.started({
          streamId: msg.start?.stream_sid ?? msg.stream_sid,
          callSid: msg.start?.call_sid,
          token: msg.start?.custom_parameters?.token,
        });
        break;
      case 'media':
        if (msg.media?.payload) {
          const audio = Buffer.from(msg.media.payload, 'base64');
          this.heard(this.mulawStream ? audio : pcm16ToMulaw(audio));
        }
        break;
      case 'mark':
        if (msg.mark?.name) this.emit('mark', msg.mark.name);
        break;
      case 'stop':
        this.stopped();
        break;
    }
  }

  private silence(bytes: number): Buffer {
    return Buffer.alloc(bytes, this.mulawStream ? 0xff : 0);
  }

  private sendFrame(frame: Buffer): void {
    this.sendJson({ event: 'media', stream_sid: this.streamId, media: { payload: frame.toString('base64') } });
  }

  /** Sends what is waiting, padded to a valid frame size. */
  private flush(): void {
    clearTimeout(this.flushTimer);
    if (this.pending.length === 0) return;
    const size = Math.max(EXOTEL_MIN_BYTES, Math.ceil(this.pending.length / EXOTEL_STEP_BYTES) * EXOTEL_STEP_BYTES);
    this.sendFrame(Buffer.concat([this.pending, this.silence(size - this.pending.length)]));
    this.pending = Buffer.alloc(0);
  }

  playAudio(mulaw: Buffer): void {
    if (mulaw.length === 0) return;
    this.sentAudio(mulaw.length);
    this.pending = Buffer.concat([this.pending, this.mulawStream ? mulaw : mulawToPcm16(mulaw)]);
    while (this.pending.length >= EXOTEL_MIN_BYTES) {
      this.sendFrame(this.pending.subarray(0, EXOTEL_MIN_BYTES));
      this.pending = this.pending.subarray(EXOTEL_MIN_BYTES);
    }
    clearTimeout(this.flushTimer);
    if (this.pending.length) {
      this.flushTimer = setTimeout(() => this.flush(), EXOTEL_FLUSH_MS);
      this.flushTimer.unref?.();
    }
  }

  clearAudio(): void {
    clearTimeout(this.flushTimer);
    this.pending = Buffer.alloc(0);
    this.sendJson({ event: 'clear', stream_sid: this.streamId });
  }

  mark(name: string): void {
    // The mark must come after the audio it marks, including the tail still waiting for a full frame.
    this.flush();
    this.sendJson({ event: 'mark', stream_sid: this.streamId, mark: { name } });
  }
}

/**
 * Dashboard "test call": the browser sends mic audio already encoded as 8 kHz mu-law and plays what
 * it gets back, echoing marks when playback reaches them, so the same session code runs unchanged.
 * Messages are JSON: {type:'start',token} | {type:'audio',audio} | {type:'mark',name} | {type:'hangup'}.
 */
export class BrowserTransport extends EventEmitter implements CallTransport {
  private closed = false;

  constructor(private readonly ws: WebSocket) {
    super();
    ws.on('message', raw => this.onMessage(wsText(raw)));
    ws.on('close', () => this.onClose());
    ws.on('error', () => this.onClose());
  }

  private onMessage(raw: string): void {
    let msg: { type?: string; token?: string; audio?: string; name?: string };
    try {
      msg = JSON.parse(raw) as typeof msg;
    } catch {
      return;
    }
    if (msg.type === 'start') this.emit('start', { token: msg.token });
    else if (msg.type === 'audio' && msg.audio) this.emit('audio', Buffer.from(msg.audio, 'base64'));
    else if (msg.type === 'mark' && msg.name) this.emit('mark', msg.name);
    else if (msg.type === 'hangup') this.onClose();
  }

  notify(event: Record<string, unknown>): void {
    if (!this.closed && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(event));
  }

  playAudio(mulaw: Buffer): void {
    this.notify({ type: 'audio', audio: mulaw.toString('base64') });
  }

  clearAudio(): void {
    this.notify({ type: 'clear' });
  }

  mark(name: string): void {
    this.notify({ type: 'mark', name });
  }

  hangup(code = 1000, reason = 'call ended'): void {
    if (this.closed) return;
    this.notify({ type: 'hangup' });
    this.closed = true;
    closeSocket(this, this.ws, code, reason);
  }

  private onClose(): void {
    const wasOpen = !this.closed;
    this.closed = true;
    if (wasOpen) this.emit('close');
  }
}
