import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AiCallingSetting } from './entities/ai-calling-setting.entity';
import { AiCallingBusinessSetting } from './entities/ai-calling-business-setting.entity';
import {
  DEFAULT_PROVIDERS,
  ProviderConfig,
  SECRET_ENV,
  SECRET_NAMES,
  SecretName,
  TELEPHONY_KEYS,
  sanitizeProviders,
} from './provider-settings';
import { TELEPHONY_NAMES } from './telephony-types';
import { decryptSecret, encryptSecret } from '../integrations/google/google-token-crypto';
import type { TwilioConfig } from './twilio.client';
import { telephonyCredentials, type TelephonyCredentials } from './telephony';
import { createLogger } from '../../common/services/logger.service';

const CONFIG_KEY = 'providers.config';
const secretKey = (name: SecretName) => `secret.${name}`;

export type SecretState = 'saved' | 'environment' | 'platform' | 'missing';

export interface ResolvedProviders {
  config: ProviderConfig;
  secrets: Record<SecretName, string | null>;
}

/**
 * Runtime provider choice and API keys. Changes take effect on the next call, with no redeploy.
 * Keys are encrypted with GOOGLE_TOKEN_ENCRYPTION_KEY (the app's existing secret key) and never returned.
 *
 * Every method takes an optional business. `null` is the platform setup (ai_calling_settings). A
 * business's own rows (ai_calling_business_settings) replace the platform's one by one; what it has not
 * saved comes from the platform (owner decision 2026-12-23). A phone company's keys go as a set.
 */
@Injectable()
export class ProviderSettingsService {
  private readonly logger = createLogger('ProviderSettings');

  constructor(
    @InjectRepository(AiCallingSetting, 'data') private readonly settings: Repository<AiCallingSetting>,
    @InjectRepository(AiCallingBusinessSetting, 'data')
    private readonly businessSettings: Repository<AiCallingBusinessSetting>,
  ) {}

  async config(businessId: string | null = null): Promise<ProviderConfig> {
    const platform = await this.platformConfig();
    if (!businessId) return platform;
    const patch = await this.businessPatch(businessId);
    return patch ? sanitizeProviders({ ...platform, ...patch }) : platform;
  }

  /** The engine choices one business changed, or null. */
  private async businessPatch(businessId: string): Promise<Record<string, unknown> | null> {
    const row = await this.businessSettings.findOne({ where: { businessId, key: CONFIG_KEY } });
    if (!row) return null;
    try {
      const value = JSON.parse(row.value) as unknown;
      return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  private async platformConfig(): Promise<ProviderConfig> {
    const row = await this.settings.findOne({ where: { key: CONFIG_KEY } });
    if (!row) return { ...DEFAULT_PROVIDERS };
    try {
      return sanitizeProviders(JSON.parse(row.value) as Record<string, unknown>);
    } catch {
      return { ...DEFAULT_PROVIDERS };
    }
  }

  async saveConfig(patch: Record<string, unknown>, businessId: string | null = null): Promise<ProviderConfig> {
    const oldPatch = businessId ? ((await this.businessPatch(businessId)) ?? {}) : {};
    const merged = sanitizeProviders({ ...(await this.platformConfig()), ...oldPatch, ...patch });
    if (merged.elevenOutputFormat && !/^[a-z]+_\d+$/.test(merged.elevenOutputFormat)) {
      throw new BadRequestException('Output format looks wrong (example: ulaw_8000)');
    }
    if (merged.llm === 'openai-compatible' && !/^https:\/\/[^\s]+$/i.test(merged.llmBaseUrl)) {
      throw new BadRequestException('The LLM base address must be an https:// address');
    }
    if (!businessId) {
      await this.settings.save({ key: CONFIG_KEY, value: JSON.stringify(merged) });
      return merged;
    }
    // Only the fields this business set, in their checked form, so later platform changes still reach the rest.
    const own: Record<string, unknown> = {};
    for (const field of Object.keys({ ...oldPatch, ...patch })) {
      if (field in DEFAULT_PROVIDERS) own[field] = merged[field as keyof ProviderConfig];
    }
    await this.businessSettings.save({ businessId, key: CONFIG_KEY, value: JSON.stringify(own) });
    return merged;
  }

  /** `value` null removes the saved key (the environment value, if any, still applies). */
  async saveSecret(name: SecretName, value: string | null, businessId: string | null = null): Promise<void> {
    if (!SECRET_NAMES.includes(name)) throw new BadRequestException('Unknown key name');
    if (value === null || value.trim() === '') {
      if (businessId) await this.businessSettings.delete({ businessId, key: secretKey(name) });
      else await this.settings.delete({ key: secretKey(name) });
      return;
    }
    const clean = value.trim();
    if (name === 'ELEVENLABS_API_KEY' && clean.length === 20) {
      throw new BadRequestException(
        'That looks like a Voice ID (20 characters), not an API key. ElevenLabs API keys start with sk_ or are 32-character hex keys. Find your key at elevenlabs.io > Profile + API key.',
      );
    }
    if (name === 'TWILIO_ACCOUNT_SID' && !/^AC[0-9a-fA-F]{32}$/.test(clean)) {
      throw new BadRequestException('Twilio Account SID starts with AC and has 34 characters');
    }
    if (name === 'TWILIO_PHONE_NUMBER' && !/^\+\d{8,15}$/.test(clean)) {
      throw new BadRequestException('Twilio number must include the country code, e.g. +15551234567');
    }
    if (name === 'PLIVO_AUTH_ID' && !/^[MS]A[A-Z0-9]{18}$/.test(clean)) {
      throw new BadRequestException(
        'Plivo Auth ID starts with MA or SA and has 20 characters (Plivo Console > Overview)',
      );
    }
    if ((name === 'PLIVO_PHONE_NUMBER' || name === 'EXOTEL_CALLER_ID') && !/^\+?\d{8,15}$/.test(clean)) {
      throw new BadRequestException('Phone number: digits only, with the country code, e.g. +918069000000');
    }
    if (businessId) await this.businessSettings.save({ businessId, key: secretKey(name), value: encryptSecret(clean) });
    else await this.settings.save({ key: secretKey(name), value: encryptSecret(clean) });
  }

  /**
   * Whether each key is set, and where it comes from. The key values are never returned. For a business:
   * 'saved' (its own), 'platform' (the platform has one, saved or in the environment), or 'missing'.
   */
  async secretStatus(businessId: string | null = null): Promise<Record<SecretName, SecretState>> {
    const saved = await this.savedSecrets();
    const out = {} as Record<SecretName, SecretState>;
    for (const name of SECRET_NAMES) {
      out[name] = saved.has(name) ? 'saved' : process.env[SECRET_ENV[name]]?.trim() ? 'environment' : 'missing';
    }
    if (!businessId) return out;
    const own = await this.businessSecretRows(businessId);
    for (const name of SECRET_NAMES) {
      out[name] = own.has(name) ? 'saved' : out[name] === 'missing' ? 'missing' : 'platform';
    }
    return out;
  }

  private async businessSecretRows(businessId: string): Promise<Map<SecretName, string>> {
    const rows = await this.businessSettings.find({ where: { businessId, key: In(SECRET_NAMES.map(secretKey)) } });
    return new Map(rows.map(r => [r.key.slice('secret.'.length) as SecretName, r.value]));
  }

  /** Encrypted saved keys by name, in one query (the dialer reads them every tick). */
  private async savedSecrets(): Promise<Map<SecretName, string>> {
    const rows = await this.settings.find({ where: { key: In(SECRET_NAMES.map(secretKey)) } });
    return new Map(rows.map(r => [r.key.slice('secret.'.length) as SecretName, r.value]));
  }

  /** Twilio credentials: the saved values, else the environment. Null until all three are set. */
  async twilio(businessId: string | null = null): Promise<TwilioConfig | null> {
    return (await this.telephony(businessId)).twilio;
  }

  /** Every phone company's credentials (null where any key is missing) and the chosen company. */
  async telephony(businessId: string | null = null): Promise<TelephonyCredentials> {
    const { config, secrets } = await this.resolve(businessId);
    return telephonyCredentials(config, secrets);
  }

  async resolve(businessId: string | null = null): Promise<ResolvedProviders> {
    const platform = await this.resolvePlatform();
    if (!businessId) return platform;
    const own = new Map<SecretName, string>();
    for (const [name, stored] of await this.businessSecretRows(businessId)) {
      try {
        own.set(name, decryptSecret(stored));
      } catch (err) {
        this.logger.warn(
          `Could not decrypt a business's saved ${name}; using the platform key: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    const secrets = { ...platform.secrets };
    for (const [name, value] of own) secrets[name] = value;
    // A phone company's keys go as a set: never a business's account with the platform's token.
    for (const company of TELEPHONY_NAMES) {
      const keys = TELEPHONY_KEYS[company];
      if (keys.some(k => own.has(k))) for (const k of keys) secrets[k] = own.get(k) ?? null;
    }
    return { config: await this.config(businessId), secrets };
  }

  /**
   * Auth tokens a Twilio callback may be signed with: the platform's, and those of businesses that saved
   * their own Twilio account (only the ones matching `accountSid` when Twilio sent it).
   */
  async twilioSignatureTokens(accountSid?: string): Promise<Array<{ businessId: string | null; authToken: string }>> {
    const out: Array<{ businessId: string | null; authToken: string }> = [];
    const platform = await this.twilio(null);
    if (platform) out.push({ businessId: null, authToken: platform.authToken });
    // shortcut: decrypts every business's Twilio SID per callback; index the SID if many businesses bring their own Twilio
    const rows = await this.businessSettings.find({ where: { key: secretKey('TWILIO_ACCOUNT_SID') } });
    for (const row of rows) {
      try {
        if (accountSid && decryptSecret(row.value) !== accountSid) continue;
      } catch {
        continue;
      }
      const twilio = await this.twilio(row.businessId);
      if (twilio) out.push({ businessId: row.businessId, authToken: twilio.authToken });
    }
    return out;
  }

  private async resolvePlatform(): Promise<ResolvedProviders> {
    const saved = await this.savedSecrets();
    const secrets = {} as Record<SecretName, string | null>;
    for (const name of SECRET_NAMES) {
      const stored = saved.get(name);
      const fromEnv = process.env[SECRET_ENV[name]]?.trim() || null;
      if (stored) {
        try {
          secrets[name] = decryptSecret(stored);
        } catch (err) {
          this.logger.warn(
            `Could not decrypt saved ${name} (falling back to environment): ${err instanceof Error ? err.message : String(err)}`,
          );
          secrets[name] = fromEnv;
        }
      } else {
        secrets[name] = fromEnv;
      }
    }
    return { config: await this.platformConfig(), secrets };
  }

  /** Fetches the list of voices available in the configured ElevenLabs account. */
  async listElevenLabsVoices(businessId: string | null = null): Promise<{
    configured: boolean;
    voices: Array<{ id: string; name: string; category?: string; description?: string }>;
    error?: string;
  }> {
    const { secrets } = await this.resolve(businessId);
    const apiKey = secrets.ELEVENLABS_API_KEY || process.env.ELEVENLABS_API_KEY?.trim();
    if (!apiKey) {
      return { configured: false, voices: [] };
    }
    try {
      const res = await fetch('https://api.elevenlabs.io/v1/voices', {
        headers: { 'xi-api-key': apiKey },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        return {
          configured: true,
          voices: [],
          error: res.status === 401 ? 'Invalid ElevenLabs API key' : `ElevenLabs returned HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as {
        voices?: Array<{ voice_id: string; name: string; category?: string; description?: string }>;
      };
      const voices = (data.voices || []).map(v => ({
        id: v.voice_id,
        name: v.name,
        category: v.category,
        description: v.description,
      }));
      return { configured: true, voices };
    } catch (err) {
      return {
        configured: true,
        voices: [],
        error: `Could not reach ElevenLabs: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
