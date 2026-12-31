import { TwilioClient, type TwilioConfig } from './twilio.client';
import { PlivoClient, type PlivoConfig } from './plivo.client';
import { ExotelClient, type ExotelConfig } from './exotel.client';
import type { ProviderConfig, SecretName } from './provider-settings';
import {
  TELEPHONY_PRIORITY,
  type CallLinks,
  type LineName,
  type TelephonyName,
  type TelephonyProvider,
} from './telephony-types';
import type { CallTokens } from './transports';

export { TelephonyApiError, TELEPHONY_PRIORITY } from './telephony-types';
export type { TelephonyName, TelephonyProvider } from './telephony-types';

export interface TelephonyCredentials {
  twilio: TwilioConfig | null;
  plivo: PlivoConfig | null;
  exotel: ExotelConfig | null;
  /** The company that places new calls, or null when the chosen one has no complete keys. */
  active: TelephonyName | null;
}

/** Each company's credentials (null until every key it needs is set) and which one is active. */
export function telephonyCredentials(
  config: Pick<ProviderConfig, 'telephony' | 'exotelApiHost'>,
  secrets: Partial<Record<SecretName, string | null>>,
): TelephonyCredentials {
  const s = secrets;
  const creds: Omit<TelephonyCredentials, 'active'> = {
    twilio:
      s.TWILIO_ACCOUNT_SID && s.TWILIO_AUTH_TOKEN && s.TWILIO_PHONE_NUMBER
        ? { accountSid: s.TWILIO_ACCOUNT_SID, authToken: s.TWILIO_AUTH_TOKEN, fromNumber: s.TWILIO_PHONE_NUMBER }
        : null,
    plivo:
      s.PLIVO_AUTH_ID && s.PLIVO_AUTH_TOKEN && s.PLIVO_PHONE_NUMBER
        ? { authId: s.PLIVO_AUTH_ID, authToken: s.PLIVO_AUTH_TOKEN, fromNumber: s.PLIVO_PHONE_NUMBER }
        : null,
    exotel:
      s.EXOTEL_ACCOUNT_SID && s.EXOTEL_API_KEY && s.EXOTEL_API_TOKEN && s.EXOTEL_CALLER_ID
        ? {
            accountSid: s.EXOTEL_ACCOUNT_SID,
            apiKey: s.EXOTEL_API_KEY,
            apiToken: s.EXOTEL_API_TOKEN,
            callerId: s.EXOTEL_CALLER_ID,
            apiHost: config.exotelApiHost,
          }
        : null,
  };
  const active =
    config.telephony === 'auto'
      ? (TELEPHONY_PRIORITY.find(name => creds[name]) ?? null)
      : creds[config.telephony]
        ? config.telephony
        : null;
  return { ...creds, active };
}

/** The API client for one company, or null when its keys are not all set. */
export function telephonyClient(creds: TelephonyCredentials, name: TelephonyName | null): TelephonyProvider | null {
  if (name === 'twilio') return creds.twilio ? new TwilioClient(creds.twilio) : null;
  if (name === 'plivo') return creds.plivo ? new PlivoClient(creds.plivo) : null;
  if (name === 'exotel') return creds.exotel ? new ExotelClient(creds.exotel) : null;
  return null;
}

/** Audio websocket path per line; Twilio keeps its original path so calls in flight still connect. */
export const STREAM_PATHS: Record<LineName, string> = {
  twilio: '/api/ai-calling/stream',
  plivo: '/api/ai-calling/stream/plivo',
  exotel: '/api/ai-calling/stream/exotel',
  sim: '/api/ai-calling/stream/sim',
};

/**
 * The addresses a company uses for one call. Every one carries a key only this server can make for this
 * call (Twilio's status callback is checked by Twilio's signature instead), so a forged request for
 * another call, or for a call we never placed, is refused.
 */
export function callLinks(name: LineName, publicUrl: string, callId: string, tokens: CallTokens): CallLinks {
  // The paired phone already knows this server: it only needs the path, and reports the call on its own socket.
  if (name === 'sim') {
    const streamUrl = `${STREAM_PATHS.sim}?token=${encodeURIComponent(tokens.issue(callId))}`;
    return { answerUrl: '', statusUrl: '', streamUrl };
  }
  const auth = `callId=${encodeURIComponent(callId)}&key=${tokens.callKey(callId)}`;
  const wss = `wss://${publicUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')}${STREAM_PATHS[name]}`;
  if (name === 'twilio') {
    return {
      answerUrl: `${publicUrl}/api/ai-calling/twilio/twiml?${auth}`,
      statusUrl: `${publicUrl}/api/ai-calling/twilio/status`,
      streamUrl: wss,
    };
  }
  return {
    answerUrl: `${publicUrl}/api/ai-calling/voice/${name}/answer?${auth}`,
    statusUrl: `${publicUrl}/api/ai-calling/voice/${name}/status?${auth}`,
    // The token opens the audio stream once; Exotel dials straight into it, so it is made at dial time.
    streamUrl: `${wss}?token=${encodeURIComponent(tokens.issue(callId))}`,
  };
}
