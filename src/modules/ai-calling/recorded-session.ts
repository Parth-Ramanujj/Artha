import { EventEmitter } from 'events';
import { aiCallingLog } from './ai-calling-log.service';
import type { CallEndReason, CallSessionResult, CallTransport } from './call-session';
import type { TranscriptTurn } from './entities/ai-call.entity';
import { asksNotToBeCalled } from './opt-out';
import type { FinalTranscript, SpeechFactory, SttStream } from './sarvam';

/** 8 kHz mu-law: one byte a sample. */
export const RECORDING_RATE = 8000;
// The person may hang up at any moment, so only a little of the recording is sent ahead of what was played.
const AHEAD_SECONDS = 5;
// After the recording the person can answer: the call ends once they have been quiet this long.
const LISTEN_MS = 6000;
// Far more than the answer needs; ends a call whose sound stopped moving.
const EXTRA_MS = 45_000;

export interface RecordedSessionConfig {
  recording: Buffer;
  name: string;
  speech: SpeechFactory;
  /** Without it the recording is played, but nobody hears what the person says. */
  sttKey: string | null;
  callId: string;
  channel: 'phone' | 'browser';
  listenMs?: number;
}

/**
 * Plays the business's own recording on a call, like an announcement, and writes down what the person says.
 * Emits 'turn' and 'ended' as CallSession does, with how much of the recording was really played.
 */
export class RecordedSession extends EventEmitter {
  readonly turns: TranscriptTurn[] = [];
  private readonly seconds: number;
  private stt?: SttStream;
  private sent = 0;
  private heard = 0;
  private ended = false;
  private listenTimer?: NodeJS.Timeout;
  private limitTimer?: NodeJS.Timeout;

  constructor(
    private readonly transport: CallTransport,
    private readonly config: RecordedSessionConfig,
  ) {
    super();
    this.seconds = Math.ceil(config.recording.length / RECORDING_RATE);
  }

  start(): void {
    this.transport.on('audio', (audio: Buffer) => this.stt?.send(audio));
    this.transport.on('mark', (name: string) => this.onPlayed(Number(name)));
    this.transport.on('close', () => this.finish('customer_hung_up'));
    this.limitTimer = setTimeout(() => this.finish('time_limit'), this.seconds * 1000 + EXTRA_MS);
    this.limitTimer.unref?.();
    if (this.config.sttKey !== null) {
      this.stt = this.config.speech.stt({ apiKey: this.config.sttKey, languageCode: 'auto' });
      this.stt.on('speech_start', () => this.listen());
      this.stt.on('final', (said: FinalTranscript) => this.onSaid(said));
      // The recording is what matters: it goes on when nobody can write down the answer.
      this.stt.on('error', (err: Error) =>
        aiCallingLog.warn('stt', `Speech recognition error: ${err.message}`, {
          callId: this.config.callId,
          channel: this.config.channel,
        }),
      );
    }
    this.add({ role: 'agent', text: `▶ ${this.config.name}` });
    this.play();
  }

  private play(): void {
    for (; this.sent < this.seconds && this.sent < this.heard + AHEAD_SECONDS; this.sent++) {
      const at = this.sent * RECORDING_RATE;
      this.transport.playAudio(this.config.recording.subarray(at, at + RECORDING_RATE));
      this.transport.mark(String(this.sent + 1));
    }
  }

  private onPlayed(second: number): void {
    if (this.ended || !(second > this.heard)) return;
    this.heard = second;
    this.play();
    this.listen();
  }

  /** Waits for the person's answer, from the end of the recording or of what they last said. */
  private listen(): void {
    if (this.heard < this.seconds) return;
    clearTimeout(this.listenTimer);
    this.listenTimer = setTimeout(() => this.finish('agent_ended'), this.config.listenMs ?? LISTEN_MS);
  }

  private onSaid({ text, language }: FinalTranscript): void {
    if (this.ended || !text.trim()) return;
    this.add({ role: 'customer', text: text.trim(), language });
    if (asksNotToBeCalled(this.turns)) this.finish('agent_ended');
    else this.listen();
  }

  private add(turn: Omit<TranscriptTurn, 'at'>): void {
    const full = { ...turn, at: new Date().toISOString() };
    this.turns.push(full);
    this.emit('turn', full);
    this.transport.notify?.({ type: 'turn', turn: full, index: this.turns.length - 1 });
  }

  finish(reason: CallEndReason, error?: string): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.listenTimer);
    clearTimeout(this.limitTimer);
    this.stt?.close();
    this.transport.notify?.({ type: 'ended', reason });
    if (reason !== 'customer_hung_up') this.transport.hangup();
    const said = this.turns.filter(t => t.role === 'customer');
    const result: CallSessionResult = {
      transcript: this.turns,
      language: said.at(-1)?.language === 'hi-IN' ? 'hi-IN' : 'gu-IN',
      reason,
      customerSpoke: said.length > 0,
      heardSeconds: this.heard,
      ...(error && { error }),
    };
    this.emit('ended', result);
  }
}
