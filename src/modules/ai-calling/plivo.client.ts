import {
  TelephonyApiError,
  type CallLinks,
  type ProviderCallState,
  type StatusUpdate,
  type TelephonyProvider,
} from './telephony-types';

/** Plivo Voice API. Docs: plivo.com/docs/voice/api/calls.md, .../audio-streaming/xml/stream.md */
export interface PlivoConfig {
  authId: string;
  authToken: string;
  /** A number rented in this Plivo account (Indian numbers need accepted KYC). */
  fromNumber: string;
}

const API = 'https://api.plivo.com/v1/Account';

/** Plivo's final CallStatus words mapped onto the dialer's (Twilio's). */
const FINAL: Record<string, string> = {
  completed: 'completed',
  busy: 'busy',
  'no-answer': 'no-answer',
  timeout: 'no-answer',
  failed: 'failed',
  cancel: 'canceled',
};

/** Hang-up causes (plivo.com/docs/voice/troubleshooting/hangup-causes.md) for calls that never connected. */
const CAUSE: Record<string, string> = {
  'Busy Line': 'busy',
  Rejected: 'busy',
  'No Answer': 'no-answer',
  Canceled: 'canceled',
};

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/**
 * Answer XML that streams the call both ways as 8 kHz mu-law, the format the call session speaks.
 * keepCallAlive makes Plivo wait for the stream to end; without it Plivo runs on past <Stream>, finds no more
 * XML and hangs up a second after the answer. When the stream ends there is no more XML, so the call ends.
 * The call token is in the stream URL's query: Plivo's extraHeaders only allow letters and digits.
 */
export function plivoStreamXml(streamUrl: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Stream bidirectional="true" keepCallAlive="true" audioTrack="inbound" contentType="audio/x-mulaw;rate=8000">${escapeXml(streamUrl)}</Stream></Response>`;
}

/** Plivo's ring/answer/hangup callback in the dialer's vocabulary. */
export function parsePlivoStatus(body: Record<string, unknown>): StatusUpdate {
  const text = (key: string) => (typeof body[key] === 'string' ? body[key] : '');
  const raw = text('CallStatus');
  const status = raw === 'ringing' || raw === 'in-progress' ? raw : (FINAL[raw] ?? '');
  const cause = text('HangupCauseName');
  return {
    sid: text('CallUUID') || undefined,
    status,
    duration: Number(text('Duration') || text('BillDuration')) || 0,
    // "Normal Hangup" and friends are not errors; anything on a failed call is the reason it failed.
    error: status === 'failed' && cause ? `Plivo: ${cause}` : undefined,
  };
}

export class PlivoClient implements TelephonyProvider {
  readonly name = 'plivo';

  constructor(private readonly config: PlivoConfig) {}

  private async request(
    method: string,
    path: string,
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const res = await fetch(`${API}/${encodeURIComponent(this.config.authId)}${path}`, {
      method,
      headers: {
        Authorization: `Basic ${Buffer.from(`${this.config.authId}:${this.config.authToken}`).toString('base64')}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const message =
        typeof json.error === 'string' ? json.error : typeof json.message === 'string' ? json.message : '';
      throw new TelephonyApiError(message || `Plivo returned HTTP ${res.status}`, res.status);
    }
    return json;
  }

  /**
   * Plivo answers with a request id only; the call's real CallUUID arrives with the ring/answer/hangup
   * callbacks, and the dialer stores it then.
   */
  async createCall(input: {
    to: string;
    links: CallLinks;
    maxSeconds?: number;
  }): Promise<{ sid: string; status: string }> {
    const json = await this.request('POST', '/Call/', {
      from: this.config.fromNumber.replace(/^\+/, ''),
      to: input.to.replace(/^\+/, ''),
      answer_url: input.links.answerUrl,
      answer_method: 'POST',
      ring_url: input.links.statusUrl,
      ring_method: 'POST',
      hangup_url: input.links.statusUrl,
      hangup_method: 'POST',
      ring_timeout: 45,
      ...(input.maxSeconds ? { time_limit: input.maxSeconds } : {}),
    });
    return { sid: String(json.request_uuid), status: 'queued' };
  }

  async getCall(callUuid: string): Promise<ProviderCallState> {
    const id = encodeURIComponent(callUuid);
    const live = await this.request('GET', `/Call/${id}/?status=live`).catch(() => null);
    if (live) return { status: 'in-progress', duration: 0 };
    const cdr = await this.request('GET', `/Call/${id}/`);
    const duration = Number(cdr.bill_duration ?? cdr.call_duration) || 0;
    if (cdr.answer_time) return { status: 'completed', duration };
    return { status: CAUSE[String(cdr.hangup_cause_name)] ?? 'failed', duration };
  }

  async hangup(callUuid: string): Promise<void> {
    // DELETE /Call/ without an id hangs up every call on the account.
    if (!callUuid.trim()) throw new TelephonyApiError('No Plivo call id to hang up', 400);
    await this.request('DELETE', `/Call/${encodeURIComponent(callUuid)}/`);
  }

  /** Wrong keys answer 401; an empty prepaid balance cannot place calls. */
  async verify(): Promise<void> {
    const account = await this.request('GET', '/');
    const credits = Number(account.cash_credits);
    if (account.cash_credits !== undefined && Number.isFinite(credits) && credits <= 0) {
      throw new TelephonyApiError(
        'The Plivo account balance is 0; add credits in the Plivo Console to place calls',
        402,
      );
    }
  }
}
