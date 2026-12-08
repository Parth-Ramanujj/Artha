import {
  TelephonyApiError,
  type CallLinks,
  type ProviderCallState,
  type StatusUpdate,
  type TelephonyProvider,
} from './telephony-types';
import type { EXOTEL_API_HOSTS } from './provider-settings';

/**
 * Exotel "Connect Voice AI": dials the customer and opens our audio websocket when they answer.
 * Docs: developer.exotel.com/docs/agentstream/connect-voice-ai.md (must be enabled on the account by Exotel).
 */
export interface ExotelConfig {
  accountSid: string;
  apiKey: string;
  apiToken: string;
  /** The ExoPhone customers see. */
  callerId: string;
  /** api.in.exotel.com (Mumbai) or api.exotel.com (Singapore): where the account lives. */
  apiHost: (typeof EXOTEL_API_HOSTS)[number];
}

/** Exotel's call states already use the dialer's (Twilio's) words. */
const KNOWN = new Set(['queued', 'ringing', 'in-progress', 'completed', 'failed', 'busy', 'no-answer', 'canceled']);

/** A field as text when it is a string or number (Exotel's docs disagree on which), else ''. */
function text(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

/** Exotel's status callback (JSON) in the dialer's vocabulary. */
export function parseExotelStatus(body: Record<string, unknown>): StatusUpdate {
  const event = text(body, 'EventType');
  const raw = event === 'ringing' ? 'ringing' : event === 'answered' ? 'in-progress' : text(body, 'Status');
  return {
    sid: text(body, 'CallSid') || undefined,
    status: KNOWN.has(raw) ? raw : '',
    duration: Number(text(body, 'ConversationDuration') || text(body, 'Duration')) || 0,
  };
}

export class ExotelClient implements TelephonyProvider {
  readonly name = 'exotel';

  constructor(private readonly config: ExotelConfig) {}

  private async request(
    method: 'GET' | 'POST',
    path: string,
    form?: URLSearchParams,
  ): Promise<Record<string, unknown>> {
    const res = await fetch(
      `https://${this.config.apiHost}/v1/Accounts/${encodeURIComponent(this.config.accountSid)}${path}`,
      {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.config.apiKey}:${this.config.apiToken}`).toString('base64')}`,
          ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: form,
        signal: AbortSignal.timeout(15000),
      },
    );
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const ex = json.RestException as { Message?: unknown } | undefined;
      const message = typeof ex?.Message === 'string' ? ex.Message : `Exotel returned HTTP ${res.status}`;
      const hint = res.status === 403 ? ' (ask Exotel to enable Connect Voice AI / AgentStream on the account)' : '';
      throw new TelephonyApiError(message + hint, res.status);
    }
    return json;
  }

  async createCall(input: { to: string; links: CallLinks }): Promise<{ sid: string; status: string }> {
    const form = new URLSearchParams({
      From: input.to, // Exotel calls the customer number "From" on this API
      CallerId: this.config.callerId,
      StreamUrl: input.links.streamUrl,
      StreamType: 'bidirectional',
      StatusCallback: input.links.statusUrl,
      // The default form encoding is multipart, which the API does not parse; JSON it does.
      StatusCallbackContentType: 'application/json',
    });
    form.append('StatusCallbackEvents[]', 'ringing');
    form.append('StatusCallbackEvents[]', 'terminal');
    const json = await this.request('POST', '/Calls/connect.json', form);
    const call = (json.Call ?? {}) as Record<string, unknown>;
    const sid = text(call, 'Sid');
    if (!sid) throw new TelephonyApiError('Exotel did not return a call id', 502);
    return { sid, status: text(call, 'Status') || 'queued' };
  }

  async getCall(callSid: string): Promise<ProviderCallState> {
    const json = await this.request('GET', `/Calls/${encodeURIComponent(callSid)}.json`);
    const call = (json.Call ?? {}) as Record<string, unknown>;
    return { status: text(call, 'Status'), duration: Number(text(call, 'Duration')) || 0 };
  }

  /**
   * Exotel has no hang-up request for Voice AI calls: closing the audio websocket ends the call, and the
   * stream transport does that. Nothing to do here.
   */
  async hangup(): Promise<void> {}

  /** Wrong keys answer 401; an account without AgentStream answers 403. */
  async verify(): Promise<void> {
    const res = await fetch(
      `https://${this.config.apiHost}/v1/Accounts/${encodeURIComponent(this.config.accountSid)}/ActiveStreams`,
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.config.apiKey}:${this.config.apiToken}`).toString('base64')}`,
        },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (res.status === 401) throw new TelephonyApiError('Exotel refused the API key or token', 401);
    if (res.status === 403) {
      throw new TelephonyApiError('Exotel AgentStream is not enabled on this account; ask hello@exotel.com', 403);
    }
    if (!res.ok) throw new TelephonyApiError(`Exotel returned HTTP ${res.status}`, res.status);
  }
}
