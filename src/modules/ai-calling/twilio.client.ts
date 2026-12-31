import {
  TelephonyApiError,
  type CallLinks,
  type ProviderCallState,
  type StatusUpdate,
  type TelephonyProvider,
} from './telephony-types';
import { createHmac, timingSafeEqual } from 'crypto';

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

export interface TwilioCallResult {
  sid: string;
  status: string;
}

export interface TwilioNotification {
  errorCode: string;
  messageText: string;
  logLevel: string;
  dateCreated: string;
  callSid?: string;
}

export class TwilioApiError extends TelephonyApiError {}

const API = 'https://api.twilio.com/2010-04-01';

export function twilioConfigFromEnv(env: NodeJS.ProcessEnv = process.env): TwilioConfig | null {
  const accountSid = env.TWILIO_ACCOUNT_SID?.trim();
  const authToken = env.TWILIO_AUTH_TOKEN?.trim();
  const fromNumber = env.TWILIO_PHONE_NUMBER?.trim();
  return accountSid && authToken && fromNumber ? { accountSid, authToken, fromNumber } : null;
}

function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/**
 * TwiML that connects the answered call to our media stream; the token travels as a stream parameter.
 * The <Say> after <Connect> only plays if the stream could not be opened, instead of a silent hang-up.
 */
export function streamTwiml(streamUrl: string, params: Record<string, string>, statusCallback?: string): string {
  const callback = statusCallback ? ` statusCallback="${escapeXml(statusCallback)}" statusCallbackMethod="POST"` : '';
  const parameters = Object.entries(params)
    .map(([name, value]) => `<Parameter name="${escapeXml(name)}" value="${escapeXml(value)}"/>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="${escapeXml(streamUrl)}"${callback}>${parameters}</Stream></Connect><Say>Sorry, the assistant could not be connected. We will call you back.</Say></Response>`;
}

export interface GatherTwimlOptions {
  /** HTTPS URL to pre-synthesized AI speech audio (Sarvam / ElevenLabs WAV). */
  playUrl?: string;
  /** Fallback text spoken by Twilio <Say> only if AI audio synthesis failed. */
  sayText?: string;
  language: 'gu-IN' | 'hi-IN';
  actionUrl: string;
  redirectUrl?: string;
  timeoutSeconds?: number;
  hangup?: boolean;
}

/**
 * TwiML for turn-based Speech Recognition calls (included in Twilio Free Trial units).
 * Nests <Play> inside <Gather input="speech"> so customers can naturally speak over the prompt.
 */
export function gatherTwiml(opts: GatherTwimlOptions): string {
  const sayLang = opts.language === 'hi-IN' ? 'hi-IN' : 'gu-IN';
  const sayVoice = opts.language === 'hi-IN' ? 'Google.hi-IN-Wavenet-D' : 'Google.gu-IN-Wavenet-D';
  const promptXml = opts.playUrl
    ? `<Play>${escapeXml(opts.playUrl)}</Play>`
    : opts.sayText
      ? `<Say language="${sayLang}" voice="${sayVoice}">${escapeXml(opts.sayText)}</Say>`
      : '';
  if (opts.hangup) {
    return `<?xml version="1.0" encoding="UTF-8"?><Response>${promptXml}<Hangup/></Response>`;
  }
  const timeout = Math.max(3, Math.min(15, Math.round(opts.timeoutSeconds ?? 6)));
  const redirectXml = opts.redirectUrl ? `<Redirect method="POST">${escapeXml(opts.redirectUrl)}</Redirect>` : '';
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Gather input="speech" language="${escapeXml(opts.language)}" speechTimeout="auto" timeout="${timeout}" action="${escapeXml(opts.actionUrl)}" method="POST">${promptXml}</Gather>${redirectXml}</Response>`;
}

/**
 * Twilio's X-Twilio-Signature: base64 HMAC-SHA1 over the full callback URL followed by every POST
 * parameter name and value, sorted by name.
 */
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + (params[key] ?? ''), url);
  return createHmac('sha1', authToken).update(Buffer.from(data, 'utf-8')).digest('base64');
}

export function isValidTwilioSignature(
  authToken: string,
  url: string,
  params: Record<string, string>,
  signature: string | undefined,
): boolean {
  if (!signature) return false;
  const expected = Buffer.from(twilioSignature(authToken, url, params));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export class TwilioClient implements TelephonyProvider {
  readonly name = 'twilio';

  constructor(private readonly config: TwilioConfig) {}

  private get auth(): string {
    return `Basic ${Buffer.from(`${this.config.accountSid}:${this.config.authToken}`).toString('base64')}`;
  }

  private async post(path: string, form: Record<string, string | string[]>): Promise<Record<string, unknown>> {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(form)) {
      for (const v of Array.isArray(value) ? value : [value]) body.append(key, v);
    }
    const res = await fetch(`${API}/Accounts/${this.config.accountSid}${path}`, {
      method: 'POST',
      headers: { Authorization: this.auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new TwilioApiError(
        typeof json.message === 'string' ? json.message : `Twilio returned HTTP ${res.status}`,
        res.status,
        typeof json.code === 'number' ? json.code : undefined,
      );
    }
    return json;
  }

  /**
   * Places a call whose instructions Twilio fetches from `answerUrl` once it is answered. Only
   * parameters trial accounts accept are sent: they reject Twiml, Method, Timeout and
   * StatusCallbackMethod, and the defaults (POST, 60 s ring) are what we want anyway.
   */
  async createCall(input: {
    to: string;
    links: Pick<CallLinks, 'answerUrl' | 'statusUrl'>;
    maxSeconds?: number;
  }): Promise<TwilioCallResult> {
    const json = await this.post('/Calls.json', {
      To: input.to,
      From: this.config.fromNumber,
      Url: input.links.answerUrl,
      StatusCallback: input.links.statusUrl,
      StatusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'],
      // Costs extra per call and can take a person for a machine, so only when asked for.
      ...(process.env.AI_CALLING_MACHINE_DETECTION === 'true' ? { MachineDetection: 'Enable' } : {}),
      ...(input.maxSeconds ? { TimeLimit: String(input.maxSeconds) } : {}),
    });
    return { sid: String(json.sid), status: String(json.status) };
  }

  /** A call's current status and duration, for when its status callback never arrived. */
  async getCall(callSid: string): Promise<ProviderCallState> {
    const json = await this.getJson(`/Calls/${encodeURIComponent(callSid)}.json`);
    return { status: String(json.status), duration: Number(json.duration) || 0 };
  }

  async hangup(callSid: string): Promise<void> {
    await this.post(`/Calls/${callSid}.json`, { Status: 'completed' });
  }

  private async getJson(path: string, timeoutMs = 10000): Promise<Record<string, unknown>> {
    const res = await fetch(`${API}/Accounts/${this.config.accountSid}${path}`, {
      headers: { Authorization: this.auth },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      throw new TwilioApiError(
        typeof json.message === 'string' ? json.message : `HTTP ${res.status}`,
        res.status,
        typeof json.code === 'number' ? json.code : undefined,
      );
    }
    return json;
  }

  async verify(): Promise<void> {
    await this.check();
  }

  /** "Trial" or "Full": one quick lookup, for choosing the call mode while Twilio waits for TwiML. */
  async accountType(): Promise<string> {
    const account = await this.getJson('.json', 4000);
    return typeof account.type === 'string' ? account.type : 'unknown';
  }

  /**
   * Account type ("Trial"/"Full") and whether the configured From number belongs to it. Throws with
   * Twilio's own reason when the account cannot place calls (expired trial, suspended, no funds).
   */
  async check(): Promise<{ accountType: string; fromNumberOwned: boolean; verifiedCallerIds: number }> {
    const [account, numbers, callerIds, balance] = await Promise.all([
      this.getJson('.json'),
      this.getJson(`/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(this.config.fromNumber)}`),
      this.getJson('/OutgoingCallerIds.json'),
      this.getJson('/Balance.json').catch((): Record<string, unknown> => ({})),
      // An expired trial still answers the lookups above; only the call resources say it is blocked.
      this.getJson('/Calls.json?PageSize=1'),
    ]);
    if (typeof account.status === 'string' && account.status !== 'active') {
      throw new TwilioApiError(`The Twilio account is ${account.status}; calls cannot be placed`, 403);
    }
    const funds = Number(balance.balance);
    if (typeof balance.balance === 'string' && Number.isFinite(funds) && funds <= 0) {
      throw new TwilioApiError('The Twilio account balance is 0; add funds in the Twilio Console to place calls', 402);
    }
    return {
      accountType: typeof account.type === 'string' ? account.type : 'unknown',
      fromNumberOwned: Array.isArray(numbers.incoming_phone_numbers) && numbers.incoming_phone_numbers.length > 0,
      verifiedCallerIds: Array.isArray(callerIds.outgoing_caller_ids) ? callerIds.outgoing_caller_ids.length : 0,
    };
  }

  /** Fetch Twilio Debugger notifications recorded for a specific CallSid. */
  async getCallNotifications(callSid: string): Promise<TwilioNotification[]> {
    try {
      const json = await this.getJson(`/Calls/${encodeURIComponent(callSid)}/Notifications.json?PageSize=10`, 4000);
      return parseNotifications(json.notifications);
    } catch {
      return [];
    }
  }

  /**
   * Recent account-wide Debugger alerts (errors/warnings). Twilio removed the old account-level
   * /Notifications.json list (it answers 404); the Monitor API holds them now. Paid accounts only.
   */
  async getRecentNotifications(limit = 5): Promise<TwilioNotification[]> {
    try {
      const res = await fetch(`https://monitor.twilio.com/v1/Alerts?PageSize=${Math.max(1, Math.min(limit, 20))}`, {
        headers: { Authorization: this.auth },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return [];
      const json = (await res.json().catch(() => ({}))) as { alerts?: unknown };
      if (!Array.isArray(json.alerts)) return [];
      return json.alerts
        .map(item => {
          const row = item as Record<string, unknown>;
          const text = typeof row.alert_text === 'string' ? row.alert_text : '';
          return {
            errorCode:
              typeof row.error_code === 'string' || typeof row.error_code === 'number' ? String(row.error_code) : '',
            // The alert text is a query string ("Msg=...&sourceComponent=..."); the message is its Msg part.
            messageText: (new URLSearchParams(text).get('Msg') ?? text).trim(),
            logLevel: typeof row.log_level === 'string' ? row.log_level : '',
            dateCreated: typeof row.date_created === 'string' ? row.date_created : '',
            callSid: typeof row.resource_sid === 'string' ? row.resource_sid : undefined,
          };
        })
        .filter(n => n.errorCode || n.messageText);
    } catch {
      return [];
    }
  }
}

function parseNotifications(raw: unknown): TwilioNotification[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(item => {
      const row = item as Record<string, unknown>;
      return {
        errorCode:
          typeof row.error_code === 'string'
            ? row.error_code
            : typeof row.error_code === 'number'
              ? String(row.error_code)
              : '',
        messageText: typeof row.message_text === 'string' ? row.message_text.trim() : '',
        logLevel: typeof row.log === 'string' ? row.log : '',
        dateCreated: typeof row.date_created === 'string' ? row.date_created : '',
        callSid: typeof row.call_sid === 'string' ? row.call_sid : undefined,
      };
    })
    .filter(n => n.errorCode || n.messageText);
}

/** Twilio's status callback in the dialer's vocabulary (Twilio's own words are that vocabulary). */
export function parseTwilioStatus(body: Record<string, string>): StatusUpdate {
  return {
    sid: body.CallSid || undefined,
    status: body.CallStatus ?? '',
    duration: Number(body.CallDuration ?? 0) || 0,
    error: body.ErrorMessage || undefined,
  };
}
