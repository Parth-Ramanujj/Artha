import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { AiCallingSetting } from './entities/ai-calling-setting.entity';
import {
  DEFAULT_PROVIDERS,
  ProviderConfig,
  SECRET_ENV,
  SECRET_NAMES,
  SecretName,
  sanitizeProviders,
} from './provider-settings';
import { decryptSecret, encryptSecret } from '../integrations/google/google-token-crypto';
import type { TwilioConfig } from './twilio.client';
import { telephonyCredentials, type TelephonyCredentials } from './telephony';
import { createLogger } from '../../common/services/logger.service';

const CONFIG_KEY = 'providers.config';
const secretKey = (name: SecretName) => `secret.${name}`;

export interface ResolvedProviders {
  config: ProviderConfig;
  secrets: Record<SecretName, string | null>;
}

/**
 * Runtime provider choice and API keys. Changes take effect on the next call, with no redeploy.
 * Keys are encrypted with GOOGLE_TOKEN_ENCRYPTION_KEY (the app's existing secret key) and never returned.
 */
@Injectable()
export class ProviderSettingsService {
  private readonly logger = createLogger('ProviderSettings');

  constructor(@InjectRepository(AiCallingSetting, 'data') private readonly settings: Repository<AiCallingSetting>) {}

  async config(): Promise<ProviderConfig> {
    const row = await this.settings.findOne({ where: { key: CONFIG_KEY } });
    if (!row) return { ...DEFAULT_PROVIDERS };
    try {
      return sanitizeProviders(JSON.parse(row.value) as Record<string, unknown>);
    } catch {
      return { ...DEFAULT_PROVIDERS };
    }
  }

  async saveConfig(patch: Record<string, unknown>): Promise<ProviderConfig> {
    const merged = sanitizeProviders({ ...(await this.config()), ...patch });
    if (merged.elevenOutputFormat && !/^[a-z]+_\d+$/.test(merged.elevenOutputFormat)) {
      throw new BadRequestException('Output format looks wrong (example: ulaw_8000)');
    }
    if (merged.llm === 'openai-compatible' && !/^https:\/\/[^\s]+$/i.test(merged.llmBaseUrl)) {
      throw new BadRequestException('The LLM base address must be an https:// address');
    }
    await this.settings.save({ key: CONFIG_KEY, value: JSON.stringify(merged) });
    return merged;
  }

  /** `value` null removes the saved key (the environment value, if any, still applies). */
  async saveSecret(name: SecretName, value: string | null): Promise<void> {
    if (!SECRET_NAMES.includes(name)) throw new BadRequestException('Unknown key name');
    if (value === null || value.trim() === '') {
      await this.settings.delete({ key: secretKey(name) });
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
    await this.settings.save({ key: secretKey(name), value: encryptSecret(clean) });
  }

  /** Whether each key is set, and where it comes from. The key values are never returned. */
  async secretStatus(): Promise<Record<SecretName, 'saved' | 'environment' | 'missing'>> {
    const saved = await this.savedSecrets();
    const out = {} as Record<SecretName, 'saved' | 'environment' | 'missing'>;
    for (const name of SECRET_NAMES) {
      out[name] = saved.has(name) ? 'saved' : process.env[SECRET_ENV[name]]?.trim() ? 'environment' : 'missing';
    }
    return out;
  }

  /** Encrypted saved keys by name, in one query (the dialer reads them every tick). */
  private async savedSecrets(): Promise<Map<SecretName, string>> {
    const rows = await this.settings.find({ where: { key: In(SECRET_NAMES.map(secretKey)) } });
    return new Map(rows.map(r => [r.key.slice('secret.'.length) as SecretName, r.value]));
  }

  /** Twilio credentials: the saved values, else the environment. Null until all three are set. */
  async twilio(): Promise<TwilioConfig | null> {
    return (await this.telephony()).twilio;
  }

  /** Every phone company's credentials (null where any key is missing) and the chosen company. */
  async telephony(): Promise<TelephonyCredentials> {
    const { config, secrets } = await this.resolve();
    return telephonyCredentials(config, secrets);
  }

  async resolve(): Promise<ResolvedProviders> {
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
    return { config: await this.config(), secrets };
  }

  /** Fetches the list of voices available in the configured ElevenLabs account. */
  async listElevenLabsVoices(): Promise<{
    configured: boolean;
    voices: Array<{ id: string; name: string; category?: string; description?: string }>;
    error?: string;
  }> {
    const { secrets } = await this.resolve();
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
