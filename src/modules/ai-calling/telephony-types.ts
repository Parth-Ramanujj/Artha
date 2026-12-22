/** Phone companies the dialer can place calls through. */
export const TELEPHONY_NAMES = ['twilio', 'plivo', 'exotel'] as const;
export type TelephonyName = (typeof TELEPHONY_NAMES)[number];

/**
 * With the choice on "auto", the first company whose keys are all set places the calls. India-first:
 * a Plivo or Exotel account added next to an old Twilio one takes over without another setting.
 */
export const TELEPHONY_PRIORITY: readonly TelephonyName[] = ['plivo', 'exotel', 'twilio'];

/**
 * Where a provider sends a call's instructions, status updates and audio. Each provider uses the ones it
 * needs: Twilio and Plivo fetch `answerUrl` when the call is answered; Exotel opens `streamUrl` directly.
 */
export interface CallLinks {
  answerUrl: string;
  statusUrl: string;
  streamUrl: string;
}

/**
 * A call's state in Twilio's words (queued, ringing, in-progress, completed, busy, no-answer, failed,
 * canceled); every adapter maps its own provider's states onto these, so the dialer has one vocabulary.
 */
export interface ProviderCallState {
  status: string;
  /** Seconds the call was connected, when the provider says. */
  duration: number;
}

/** What the dialer needs from a phone provider. */
export interface TelephonyProvider {
  readonly name: TelephonyName;
  /** `maxSeconds`: the phone company ends the call by then, even if this server is gone. */
  createCall(input: { to: string; links: CallLinks; maxSeconds?: number }): Promise<{ sid: string; status: string }>;
  getCall(callSid: string): Promise<ProviderCallState>;
  hangup(callSid: string): Promise<void>;
  /** Throws a TelephonyApiError when the account cannot place calls (wrong keys, suspended, no balance). */
  verify(): Promise<void>;
}

/** A provider refused or failed a request. `status` is the HTTP status (0 when it never answered). */
export class TelephonyApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
  }
}

/** A status callback in the dialer's vocabulary. `sid` is the provider's id for the call, when it sends one. */
export interface StatusUpdate {
  sid?: string;
  status: string;
  duration: number;
  error?: string;
}
