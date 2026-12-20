import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { SocialAccount } from '../social-automation/entities/social-automation.entity';
import { Integration } from '../integrations/entities/integration.entity';
import { AiCallingSetting } from '../ai-calling/entities/ai-calling-setting.entity';
import { decryptSecret, encryptSecret } from '../integrations/google/google-token-crypto';
import { PUBLIC_URL_SETTING, type SecretName } from '../ai-calling/provider-settings';
import type { CredentialsExportResult } from './credentials-export.service';

export interface CredentialsImportResult {
  socialAccounts: number;
  integrations: number;
  aiSecrets: string[];
  /** Values that came from Render environment variables: the database never held them, so set them there. */
  envOnly: string[];
  skipped: string[];
}

/**
 * Restores what the "Extract all" export read from the database: social accounts, integrations and the
 * AI calling keys. Rows keep their ids, so importing the same file twice updates instead of duplicating.
 */
/** Files made before FUNC-07 carry tokens encrypted with the old server's key. */
const opens = (token: string): boolean => {
  try {
    decryptSecret(token);
    return true;
  } catch {
    return false;
  }
};

@Injectable()
export class CredentialsImportService {
  constructor(@InjectDataSource('data') private readonly data: DataSource) {}

  async importAll(file: CredentialsExportResult): Promise<CredentialsImportResult> {
    if (!file || typeof file !== 'object' || !file.exportedAt || !file.summary) {
      throw new BadRequestException('This is not an "Extract all API keys" export file');
    }
    // A damaged or hand-edited file is a 400, not a crash halfway through (API-02).
    for (const list of ['socialAccounts', 'integrations'] as const) {
      const rows = file[list] as unknown;
      if (rows != null && (!Array.isArray(rows) || rows.some(r => !r || typeof r !== 'object'))) {
        throw new BadRequestException(`"${list}" in the file must be a list of entries`);
      }
    }
    const aiPart = file.aiAndCalling as unknown;
    if (aiPart != null && (typeof aiPart !== 'object' || Array.isArray(aiPart))) {
      throw new BadRequestException('"aiAndCalling" in the file must be an object');
    }
    const out: CredentialsImportResult = {
      socialAccounts: 0,
      integrations: 0,
      aiSecrets: [],
      envOnly: [],
      skipped: [],
    };

    const social = this.data.getRepository(SocialAccount);
    for (const a of file.socialAccounts ?? []) {
      if (!a.id || !a.platform || !a.accountId || !a.accessToken) {
        out.skipped.push(`social ${a.accountName || a.id || '?'}: missing token`);
        continue;
      }
      if (/^v1\./.test(a.accessToken) && !opens(a.accessToken)) {
        out.skipped.push(`social ${a.accountName || a.id}: token from another server's key; connect the account again`);
        continue;
      }
      await social.save({
        id: a.id,
        businessId: a.businessId,
        platform: a.platform as SocialAccount['platform'],
        accountName: a.accountName,
        accountId: a.accountId,
        accessToken: a.accessToken, // stored as-is (X keeps its JSON blob), same as the export read it
        pageId: a.pageId,
        webhookVerifyToken: a.webhookVerifyToken,
        status: a.status === 'disconnected' ? 'disconnected' : 'connected',
      });
      out.socialAccounts++;
    }

    const integrations = this.data.getRepository(Integration);
    for (const i of file.integrations ?? []) {
      if (!i.id || !i.type || !i.businessId) {
        out.skipped.push(`integration ${i.name || i.id || '?'}: missing id or type`);
        continue;
      }
      const config = i.config ? { ...i.config } : null;
      // The export decrypted Google refresh tokens; the app expects them encrypted at rest.
      if (
        config &&
        typeof config.refreshToken === 'string' &&
        config.refreshToken &&
        !config.refreshToken.startsWith('v1.')
      ) {
        config.refreshToken = encryptSecret(config.refreshToken);
      }
      await integrations.save({
        id: i.id,
        businessId: i.businessId,
        type: i.type,
        name: i.name,
        status: i.status,
        enabled: i.enabled,
        config,
        metadata: i.metadata,
        lastError: i.lastError,
      });
      out.integrations++;
    }

    const ai = file.aiAndCalling;
    const settings = this.data.getRepository(AiCallingSetting);
    if (ai) {
      const secrets: Array<[SecretName, string | null | undefined, string | undefined]> = [
        ['TWILIO_ACCOUNT_SID', ai.twilio?.accountSid, ai.twilio?.source],
        ['TWILIO_AUTH_TOKEN', ai.twilio?.authToken, ai.twilio?.source],
        ['TWILIO_PHONE_NUMBER', ai.twilio?.phoneNumber, ai.twilio?.source],
        ['ELEVENLABS_API_KEY', ai.elevenLabs?.apiKey, ai.elevenLabs?.source],
        ['SARVAM_API_KEY', ai.sarvam?.apiKey, ai.sarvam?.source],
        ['DEEPGRAM_API_KEY', ai.deepgram?.apiKey, ai.deepgram?.source],
        ['CHARIOT_API_KEY', ai.chariot?.apiKey, ai.chariot?.source],
        ['LLM_API_KEY', ai.llm?.customApiKey, ai.llm?.source],
      ];
      for (const [name, value, source] of secrets) {
        if (!value?.trim()) continue;
        if (source === 'environment') {
          out.envOnly.push(name);
          continue;
        }
        await settings.save({ key: `secret.${name}`, value: encryptSecret(value.trim()) });
        out.aiSecrets.push(name);
      }

      const existing = await settings.findOne({ where: { key: 'providers.config' } });
      const config = existing ? (JSON.parse(existing.value) as Record<string, unknown>) : {};
      const restored: Record<string, unknown> = {
        elevenVoiceId: ai.elevenLabs?.voiceId,
        elevenModel: ai.elevenLabs?.model,
        elevenOutputFormat: ai.elevenLabs?.outputFormat,
        sarvamGujaratiVoice: ai.sarvam?.defaultGujaratiVoice,
        sarvamHindiVoice: ai.sarvam?.defaultHindiVoice,
        chariotVoiceId: ai.chariot?.voiceId,
        llm: ai.llm?.provider,
        llmBaseUrl: ai.llm?.customBaseUrl,
        llmModel: ai.llm?.customModel,
        groqModel: ai.llm?.groqModel,
      };
      for (const [k, v] of Object.entries(restored)) if (typeof v === 'string' && v) config[k] = v;
      await settings.save({ key: 'providers.config', value: JSON.stringify(config) });
      if (ai.telephonyPublicUrl) await settings.save({ key: PUBLIC_URL_SETTING, value: ai.telephonyPublicUrl });
    }

    // Read from env at export time: nothing to write to the database, they belong in Render's Environment tab.
    const env: Array<[string, unknown]> = [
      ['CLOUD_API_ACCESS_TOKEN', file.whatsapp?.cloudApi?.accessToken],
      ['GROQ_API_KEY', ai?.llm?.primaryGroqKey],
      ['GEMINI_API_KEY', ai?.llm?.geminiApiKey],
      ['OPENROUTER_API_KEY', ai?.llm?.openRouterApiKey],
      ['OPENAI_API_KEY', ai?.llm?.openAiApiKey],
      ['RAZORPAY_KEY_SECRET', file.platformSecrets?.razorpay?.keySecret],
      ['S3_SECRET_ACCESS_KEY', file.platformSecrets?.storageS3?.secretAccessKey],
    ];
    for (const [name, v] of env) if (v && !process.env[name]?.trim()) out.envOnly.push(name);

    return out;
  }
}
