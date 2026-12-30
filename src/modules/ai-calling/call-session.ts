import { EventEmitter } from 'events';
import { createLogger } from '../../common/services/logger.service';
import {
  AgentPersona,
  CallLanguage,
  END_CALL_MARKER,
  fillTemplate,
  isBackchannel,
  isVoiceTone,
  SentenceSplitter,
  speakable,
  STOCK_PHRASES,
  systemPrompt,
  VoiceTone,
  voiceStyle,
} from './call-brain';
import { TranscriptTurn } from './entities/ai-call.entity';
import { FinalTranscript, SpeechFactory, SttStream, TtsStream } from './sarvam';
import { aiCallingLog } from './ai-calling-log.service';

/**
 * The audio link to the person: a Twilio media stream or a browser test call. Emits 'audio' (8 kHz
 * mu-law Buffer from the person), 'mark' (name, once playback reached a mark) and 'close'.
 */
export interface CallTransport extends EventEmitter {
  playAudio(mulaw: Buffer): void;
  /** Stops whatever is still queued for playback (barge-in). */
  clearAudio(): void;
  mark(name: string): void;
  /** Ends the call; `code` and `reason` go into the websocket close, so the other side and our log can tell why. */
  hangup(code?: number, reason?: string): void;
  /** Optional live updates for a watching dashboard. */
  notify?(event: Record<string, unknown>): void;
}

export type ChatMessage = { role: 'system' | 'user' | 'assistant'; content: string };
export type ReplyStream = (messages: ChatMessage[], signal: AbortSignal) => AsyncIterable<string>;

export interface CallSessionConfig {
  agent: AgentPersona & { gujaratiVoice: string; hindiVoice: string; pace: number; maxCallSeconds: number };
  contactName?: string | null;
  /** For the diagnostic log: a business sees only lines of its own calls. */
  callId?: string;
  channel?: 'phone' | 'browser';
  /** Per-call opening line and background, e.g. a missed-call follow-up; override the agent's defaults. */
  greeting?: string | null;
  briefing?: string | null;
  sarvamApiKey: string;
  speech: SpeechFactory;
  reply: ReplyStream;
  silenceTimeoutMs?: number;
  /** How long the person must keep talking over the agent before it stops; shorter sounds are coughs or "hmm". */
  bargeInMs?: number;
  /** A reply slower than this gets a short "hmm..." so the line is never dead. */
  fillerAfterMs?: number;
  /** A reply with no first word by then counts as failed. */
  replyTimeoutMs?: number;
  /**
   * The agent's first words wait this long after the customer's sentence ends, in case they were only pausing.
   * The reply is generated meanwhile, so this rarely adds delay.
   */
  turnGraceMs?: number;
  /** Time for the goodbye once the call reaches its limit; then the line is closed whatever happens. */
  limitGraceMs?: number;
}

export type CallEndReason = 'agent_ended' | 'customer_hung_up' | 'silence' | 'time_limit' | 'stopped' | 'error';

export interface CallSessionResult {
  transcript: TranscriptTurn[];
  language: CallLanguage;
  reason: CallEndReason;
  customerSpoke: boolean;
  /** A recorded voice only: how much of it was played before the call ended. */
  heardSeconds?: number;
  error?: string;
}

const MAX_HISTORY_TURNS = 24;
// After this many failed replies in a row the agent apologises and ends instead of asking again forever.
const MAX_REPLY_FAILURES = 2;
const TONE_TAG = /^\[\[TONE:([A-Za-z]+)\]\]\s*/;
// Silence that ends the customer's sentence. Shorter cuts people who pause mid-sentence in two.
const END_OF_SPEECH_MS = 700;
// A held reply plays after this long even if the speech detector never reports the end of the customer's speech.
const MAX_HOLD_MS = 4000;
// The goodbye at the time limit takes a few seconds to say.
const LIMIT_GRACE_MS = 15_000;
// After a spoken "hmm..." filler, the reply's own opening filler would stack a second one.
const LEADING_FILLER = /^\s*(?:હમ્મ+|હં|અચ્છા|हम्म+|हं|अच्छा)(?:\s*[,.…!]+\s*|\s+)(?=\S)/u;

/**
 * One live AI conversation. Listens (speech-to-text), thinks (streamed LLM reply) and talks
 * (text-to-speech) sentence by sentence, and stops talking the moment the person starts speaking.
 * Emits 'turn' (TranscriptTurn) as the conversation grows and 'ended' (CallSessionResult) once.
 */
export class CallSession extends EventEmitter {
  private readonly logger = createLogger('AiCallSession');
  private readonly transcript: TranscriptTurn[] = [];
  private readonly tts = new Map<CallLanguage, TtsStream>();
  /** Sentences sent to each voice whose audio has not fully arrived yet. */
  private readonly unspoken = new Map<TtsStream, number>();
  private stt?: SttStream;
  private language: CallLanguage;
  private generation?: AbortController;
  private pendingMark: string | null = null;
  private lastPlayedMark: string | null = null;
  private markSeq = 0;
  private endAfterSpeech = false;
  private endReason?: CallEndReason;
  private silenceTimer?: NodeJS.Timeout;
  private limitTimer?: NodeJS.Timeout;
  private hardStopTimer?: NodeJS.Timeout;
  private silentPrompts = 0;
  private bargeTimer?: NodeJS.Timeout;
  private tone: VoiceTone = 'warm';
  private replyFailures = 0;
  private fillers = 0;
  private endError?: string;
  private ended = false;
  private customerSpoke = false;
  /** When the latest customer turn was transcribed, and what of its reply was already timed. */
  private turnAt = 0;
  private turnTimed = { token: false, audio: false };
  /** Agent audio, marks and turns held back while the customer may still be finishing their sentence. */
  private holding = false;
  private held: Array<Buffer | string> = [];
  private heldTurns: Omit<TranscriptTurn, 'at'>[] = [];
  private holdTimer?: NodeJS.Timeout;
  private holdCap?: NodeJS.Timeout;
  private customerTalking = false;
  /** Sentences of the reply in progress sent to the voice, and whether any of its audio was played. */
  private replySaid: string[] = [];
  private replyHeard = false;

  constructor(
    private readonly transport: CallTransport,
    private readonly config: CallSessionConfig,
  ) {
    super();
    this.language = config.agent.defaultLanguage === 'hi-IN' ? 'hi-IN' : 'gu-IN';
  }

  private get logMeta() {
    return { callId: this.config.callId, channel: this.config.channel };
  }

  get turns(): TranscriptTurn[] {
    return this.transcript;
  }

  start(): void {
    this.stt = this.config.speech.stt({
      apiKey: this.config.sarvamApiKey,
      languageCode: 'auto',
      silenceMs: END_OF_SPEECH_MS,
    });
    this.stt.on('speech_start', () => this.onSpeechStart());
    this.stt.on('speech_end', () => this.onSpeechEnd());
    this.stt.on('final', (t: FinalTranscript) => this.onFinal(t));
    this.stt.on('error', (err: Error) => {
      aiCallingLog.error('stt', `Speech recognition error: ${err.message}`, {
        ...this.logMeta,
        details: { error: err.message },
      });
      this.fail(err);
    });

    this.transport.on('audio', (audio: Buffer) => this.stt?.send(audio));
    this.transport.on('mark', (name: string) => this.onMark(name));
    this.transport.on('close', () => this.finish('customer_hung_up'));

    this.limitTimer = setTimeout(() => this.timeUp(), this.config.agent.maxCallSeconds * 1000);
    this.limitTimer.unref?.();
    // The goodbye waits for proof it was heard; a voice or a line that never confirms must not keep the call open.
    this.hardStopTimer = setTimeout(
      () => this.finish('time_limit'),
      this.config.agent.maxCallSeconds * 1000 + (this.config.limitGraceMs ?? LIMIT_GRACE_MS),
    );
    this.hardStopTimer.unref?.();

    const { personaName, companyName } = this.config.agent;
    const greeting = this.config.greeting || this.config.agent.greeting;
    this.sayTurn(fillTemplate(greeting, { name: this.config.contactName, persona: personaName, company: companyName }));
  }

  // ── speaking ──

  private voice(language: CallLanguage): TtsStream {
    let stream = this.tts.get(language);
    if (!stream) {
      const created = this.config.speech.tts({
        apiKey: this.config.sarvamApiKey,
        languageCode: language,
        speaker: language === 'hi-IN' ? this.config.agent.hindiVoice : this.config.agent.gujaratiVoice,
        ...voiceStyle(this.tone, this.config.agent.pace),
      });
      created.on('audio', (audio: Buffer) => {
        if (!this.ended) this.output(audio);
      });
      created.on('spoken', () => this.onSpoken(created));
      created.on('error', (err: Error) => {
        aiCallingLog.error('tts', `Speech synthesis error (${language}): ${err.message}`, {
          ...this.logMeta,
          details: { language, error: err.message },
        });
        this.fail(err);
      });
      this.tts.set(language, created);
      stream = created;
    }
    return stream;
  }

  /** The model's read of the customer's mood changes how every voice sounds from the next sentence on. */
  private setTone(tone: string): void {
    const name = tone.toLowerCase();
    if (!isVoiceTone(name) || name === this.tone) return;
    this.tone = name;
    const style = voiceStyle(name, this.config.agent.pace);
    for (const stream of this.tts.values()) stream.setStyle(style);
  }

  /** Sends one sentence to the voice in the current language. */
  private speak(sentence: string): boolean {
    const clean = speakable(sentence);
    if (!clean || this.ended) return false;
    this.clearSilence();
    const stream = this.voice(this.language);
    this.unspoken.set(stream, (this.unspoken.get(stream) ?? 0) + 1);
    stream.say(clean);
    return true;
  }

  /** Speaks and records a complete agent turn that does not come from the language model. */
  private sayTurn(text: string, endAfter = false): void {
    if (!this.speak(text)) return;
    if (endAfter) this.endAfterSpeech = true;
    this.record({ role: 'agent', text: speakable(text) });
  }

  private onSpoken(stream: TtsStream): void {
    if (this.ended) return;
    this.unspoken.set(stream, 0);
    if (this.unspokenTotal() > 0) return;
    this.pendingMark = `m${++this.markSeq}`;
    this.output(this.pendingMark);
  }

  /** Plays audio (Buffer) or sends a playback mark (string) now, or queues it while the reply is held back. */
  private output(item: Buffer | string): void {
    if (this.holding) {
      this.held.push(item);
      return;
    }
    if (typeof item === 'string') {
      this.transport.mark(item);
      return;
    }
    if (this.replySaid.length > 0) this.replyHeard = true;
    if (this.turnAt && !this.turnTimed.audio) {
      this.turnTimed.audio = true;
      this.logger.log(`Turn latency: first agent audio ${Date.now() - this.turnAt} ms after the customer's words`);
    }
    this.transport.playAudio(item);
  }

  /** Holds the agent back; it speaks once the customer has been quiet for the grace period. */
  private hold(): void {
    const grace = this.config.turnGraceMs ?? 400;
    if (grace <= 0 && !this.holding) return;
    if (!this.holding) {
      this.holding = true;
      this.holdCap = setTimeout(() => this.release(), MAX_HOLD_MS);
      this.holdCap.unref?.();
    }
    if (this.holdTimer) clearTimeout(this.holdTimer);
    this.holdTimer = undefined;
    if (this.customerTalking) return;
    this.holdTimer = setTimeout(() => this.release(), grace);
    this.holdTimer.unref?.();
  }

  private clearHold(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer);
    if (this.holdCap) clearTimeout(this.holdCap);
    this.holdTimer = this.holdCap = undefined;
    this.holding = false;
  }

  /** The customer is done: say what was held back, in order. */
  private release(): void {
    if (!this.holding || this.ended) return;
    this.clearHold();
    for (const turn of this.heldTurns.splice(0)) this.record(turn);
    for (const item of this.held.splice(0)) this.output(item);
    this.checkIdle();
  }

  /** Throws away what the voices are still producing and anything held back. */
  private silenceVoices(): void {
    this.clearHold();
    this.held = [];
    this.heldTurns = [];
    this.generation?.abort();
    this.generation = undefined;
    this.pendingMark = null;
    for (const stream of this.tts.values()) stream.reset();
    this.unspoken.clear();
  }

  private onMark(name: string): void {
    this.lastPlayedMark = name;
    this.checkIdle();
  }

  private unspokenTotal(): number {
    let total = 0;
    for (const n of this.unspoken.values()) total += n;
    return total;
  }

  private get agentTalking(): boolean {
    return (
      Boolean(this.generation) ||
      this.unspokenTotal() > 0 ||
      this.held.length > 0 ||
      (this.pendingMark !== null && this.pendingMark !== this.lastPlayedMark)
    );
  }

  /** Once everything said has been heard: hang up if the agent said goodbye, else wait for the person. */
  private checkIdle(): void {
    if (this.ended || this.agentTalking) return;
    this.pendingMark = null;
    if (this.endAfterSpeech) {
      this.finish(this.endReason ?? 'agent_ended', this.endError);
      return;
    }
    this.armSilence();
  }

  // ── listening ──

  private onSpeechStart(): void {
    if (this.ended) return;
    this.customerTalking = true;
    this.clearSilence();
    // Still talking and nothing of the reply heard yet: keep it back rather than talk over them.
    if (!this.endAfterSpeech && (this.holding || (this.generation && !this.replyHeard))) {
      this.hold();
      if (this.holding) return;
    }
    if (!this.agentTalking || this.endAfterSpeech || this.bargeTimer) return;
    // Only sustained talk is an interruption; a cough or a "hmm" while the agent speaks is not.
    this.bargeTimer = setTimeout(() => {
      this.bargeTimer = undefined;
      if (!this.ended && this.agentTalking && !this.endAfterSpeech) this.interrupt();
    }, this.config.bargeInMs ?? 450);
    this.bargeTimer.unref?.();
  }

  private onSpeechEnd(): void {
    this.customerTalking = false;
    this.clearBarge();
    if (this.holding) this.hold();
    // Speech that interrupted the agent but held no words must not leave the line waiting forever.
    if (!this.ended && !this.agentTalking) this.checkIdle();
  }

  private clearBarge(): void {
    if (this.bargeTimer) clearTimeout(this.bargeTimer);
    this.bargeTimer = undefined;
  }

  /** The person talked over the agent: stop the audio and the reply at once, like a person would. */
  private interrupt(): void {
    this.clearBarge();
    this.transport.clearAudio();
    // What the customer already heard of a reply still being written goes on record, so the model knows it.
    const partial = this.generation && this.replyHeard ? speakable(this.replySaid.join(' ')) : '';
    this.silenceVoices();
    this.replySaid = [];
    if (partial) {
      this.record({ role: 'agent', text: partial, tone: this.tone, interrupted: true });
      return;
    }
    const last = this.transcript[this.transcript.length - 1];
    if (last?.role === 'agent' && !last.interrupted) {
      last.interrupted = true;
      this.update(last);
    }
  }

  private onFinal(t: FinalTranscript): void {
    if (this.ended || !t.text) return;
    this.customerTalking = false;
    this.customerSpoke = true;
    this.silentPrompts = 0;
    // "હા" / "हम्म" while the agent talks is listening, not a turn: keep talking like a person would.
    if (this.agentTalking && !this.endAfterSpeech && isBackchannel(t.text)) {
      this.clearBarge();
      if (this.holding) this.hold();
      return;
    }
    if ((t.language === 'hi-IN' || t.language === 'gu-IN') && (t.confidence ?? 1) >= 0.6) {
      this.language = t.language;
    }
    this.turnAt = Date.now();
    this.turnTimed = { token: false, audio: false };
    const last = this.transcript[this.transcript.length - 1];
    const unheard = this.holding || (Boolean(this.generation) && !this.replyHeard);
    if (!this.endAfterSpeech && unheard && last?.role === 'customer') {
      // They only paused mid-sentence and heard none of the reply: one turn, answered once.
      this.silenceVoices();
      last.text = `${last.text} ${t.text}`;
      this.update(last);
    } else {
      // Stop first, so the cut-off reply is on record before the words that cut it off.
      if (!this.endAfterSpeech && this.agentTalking) this.interrupt();
      this.record({ role: 'customer', text: t.text, language: t.language });
      if (this.endAfterSpeech) return;
    }
    this.hold();
    void this.respond();
  }

  // ── thinking ──

  private history(): ChatMessage[] {
    // Back-to-back turns of one speaker become one message, so the model answers once, not once per piece.
    const turns: ChatMessage[] = [];
    for (const t of this.transcript.slice(-MAX_HISTORY_TURNS)) {
      const role = t.role === 'agent' ? 'assistant' : 'user';
      const content =
        (t.tone ? `[[TONE:${t.tone}]] ` : '') + (t.interrupted ? `${t.text} (the customer interrupted here)` : t.text);
      const prev = turns[turns.length - 1];
      if (prev?.role === role) prev.content += `\n${content}`;
      else turns.push({ role, content });
    }
    return [
      {
        role: 'system',
        content: systemPrompt(this.config.agent, this.config.contactName, this.language, this.config.briefing),
      },
      ...turns,
    ];
  }

  private async respond(): Promise<void> {
    const generation = new AbortController();
    this.generation = generation;
    const splitter = new SentenceSplitter();
    let full = '';
    let fed = 0;
    let spokeAny = false;
    let toneRead = false;
    let timedOut = false;
    let failed = false;
    let fillerSaid = false;
    this.replySaid = [];
    this.replyHeard = false;
    /** Aborted because the customer spoke, not because the model was too slow. */
    const cancelled = () => generation.signal.aborted && !timedOut;
    const say = (sentence: string) => {
      const text = fillerSaid && this.replySaid.length === 0 ? sentence.replace(LEADING_FILLER, '') : sentence;
      if (!this.speak(text)) return;
      this.replySaid.push(text);
      spokeAny = true;
    };

    const timeout = setTimeout(() => {
      timedOut = true;
      generation.abort();
    }, this.config.replyTimeoutMs ?? 8000);
    const filler = setTimeout(() => {
      if (spokeAny || generation.signal.aborted || this.ended) return;
      const phrases = STOCK_PHRASES[this.language].thinking;
      fillerSaid = this.speak(phrases[this.fillers++ % phrases.length]);
    }, this.config.fillerAfterMs ?? 1200);
    timeout.unref?.();
    filler.unref?.();

    // Feeds the splitter only text the person may hear: never the tone tag or end marker, nor half of one.
    const feed = (final: boolean) => {
      if (!toneRead) {
        const head = full.trimStart();
        const tag = TONE_TAG.exec(head);
        const partial =
          head.length < 7 ? '[[TONE:'.startsWith(head) : head.startsWith('[[TONE:') && !head.includes(']]');
        if (tag) {
          this.setTone(tag[1]);
          fed = full.length - head.length + tag[0].length;
        } else if (partial && !final) {
          return;
        }
        toneRead = true;
      }
      let visibleEnd = full.length;
      const marker = full.indexOf(END_CALL_MARKER);
      if (marker >= 0) {
        visibleEnd = marker;
      } else if (!final) {
        for (let p = Math.max(0, full.length - END_CALL_MARKER.length + 1); p < full.length; p++) {
          if (END_CALL_MARKER.startsWith(full.slice(p))) {
            visibleEnd = p;
            break;
          }
        }
      }
      if (visibleEnd > fed) {
        for (const sentence of splitter.push(full.slice(fed, visibleEnd))) say(sentence);
        fed = visibleEnd;
      }
    };

    try {
      for await (const chunk of this.config.reply(this.history(), generation.signal)) {
        if (generation.signal.aborted) break;
        clearTimeout(timeout);
        if (this.turnAt && !this.turnTimed.token) {
          this.turnTimed.token = true;
          this.logger.log(`Turn latency: first reply token ${Date.now() - this.turnAt} ms`);
        }
        full += chunk;
        feed(false);
        if (full.includes(END_CALL_MARKER)) break;
      }
      if (cancelled()) return;
      if (timedOut) throw new Error('no reply in time');
      feed(true);
      const tail = splitter.flush();
      if (tail) say(tail);
    } catch (err) {
      if (cancelled()) return;
      const reason = timedOut ? 'no reply in time' : err instanceof Error ? err.message : String(err);
      this.logger.warn(`Reply failed: ${reason}`);
      aiCallingLog.warn('llm', `LLM reply failed: ${reason}`, { ...this.logMeta, details: { reason } });
      full = '';
      failed = true;
    } finally {
      clearTimeout(timeout);
      clearTimeout(filler);
      if (this.generation === generation) this.generation = undefined;
    }
    if (cancelled() || this.ended) return;

    this.replyFailures = failed ? this.replyFailures + 1 : 0;
    const text = speakable(full);
    // Hanging up right after asking something leaves the customer no way to answer; wait for them.
    if (full.includes(END_CALL_MARKER) && !/[?？]\s*$/.test(text)) this.endAfterSpeech = true;
    const said = speakable(this.replySaid.join(' '));
    this.replySaid = [];
    if (said && spokeAny) {
      this.record({ role: 'agent', text: said, tone: this.tone });
    } else if (this.replyFailures >= MAX_REPLY_FAILURES) {
      this.endReason = 'error';
      this.endError = 'The language model did not answer';
      aiCallingLog.error('llm', `The language model did not answer after ${this.replyFailures} consecutive attempts`, {
        ...this.logMeta,
        details: { failures: this.replyFailures },
      });
      this.sayTurn(STOCK_PHRASES[this.language].troubleGoodbye, true);
    } else if (!this.endAfterSpeech) {
      this.sayTurn(STOCK_PHRASES[this.language].repeat);
    }
    this.checkIdle();
  }

  // ── timers ──

  private armSilence(): void {
    this.clearSilence();
    this.silenceTimer = setTimeout(() => this.onSilence(), this.config.silenceTimeoutMs ?? 7000);
    this.silenceTimer.unref?.();
  }

  private clearSilence(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = undefined;
  }

  private onSilence(): void {
    if (this.ended || this.agentTalking) return;
    this.silentPrompts++;
    const phrases = STOCK_PHRASES[this.language];
    if (this.silentPrompts >= 2) {
      this.endReason = 'silence';
      this.sayTurn(phrases.goodbyeSilent, true);
    } else {
      this.sayTurn(phrases.stillThere);
    }
  }

  private timeUp(): void {
    if (this.ended) return;
    if (this.agentTalking) this.interrupt();
    this.endReason = 'time_limit';
    this.sayTurn(STOCK_PHRASES[this.language].timeUp, true);
  }

  // ── bookkeeping ──

  /** Adds a turn. An agent turn held back with its audio goes on record once that audio plays. */
  private record(turn: Omit<TranscriptTurn, 'at'>): void {
    if (this.holding && turn.role === 'agent') {
      this.heldTurns.push(turn);
      return;
    }
    const full: TranscriptTurn = { ...turn, at: new Date().toISOString() };
    this.transcript.push(full);
    this.emit('turn', full);
    this.transport.notify?.({ type: 'turn', turn: full, index: this.transcript.length - 1 });
  }

  /** Re-sends a turn that changed (merged words, interrupted), so a watching dashboard replaces it. */
  private update(turn: TranscriptTurn): void {
    const index = this.transcript.indexOf(turn);
    if (index < 0) return;
    this.emit('turn', turn);
    this.transport.notify?.({ type: 'turn', turn, index });
  }

  private fail(err: Error): void {
    if (this.ended) return;
    this.logger.error(`Call failed: ${err.message}`);
    aiCallingLog.error('call', `Call failed: ${err.message}`, { ...this.logMeta, details: { error: err.message } });
    this.finish('error', err.message);
  }

  /** Ends the call exactly once: hangs up, closes the speech streams and reports the result. */
  finish(reason: CallEndReason, error?: string): void {
    if (this.ended) return;
    this.ended = true;
    this.clearSilence();
    this.clearBarge();
    this.clearHold();
    if (this.limitTimer) clearTimeout(this.limitTimer);
    if (this.hardStopTimer) clearTimeout(this.hardStopTimer);
    this.generation?.abort();
    this.stt?.close();
    for (const stream of this.tts.values()) stream.close();
    this.transport.notify?.({ type: 'ended', reason });
    if (reason !== 'customer_hung_up') this.transport.hangup();
    const result: CallSessionResult = {
      transcript: this.transcript,
      language: this.language,
      reason,
      customerSpoke: this.customerSpoke,
      ...(error ? { error } : {}),
    };
    this.emit('ended', result);
  }
}
