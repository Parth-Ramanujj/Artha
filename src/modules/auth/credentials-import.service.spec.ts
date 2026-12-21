import { CredentialsImportService } from './credentials-import.service';
import { decryptSecret } from '../integrations/google/google-token-crypto';
import type { CredentialsExportResult } from './credentials-export.service';

describe('CredentialsImportService', () => {
  const saved: Record<string, unknown[]> = {};
  const repo = (name: string) => ({
    save: jest.fn((row: unknown) => Promise.resolve((saved[name] ??= []).push(row))),
    findOne: jest.fn(() => Promise.resolve(null)),
  });
  const repos: Record<string, ReturnType<typeof repo>> = {};
  const data = { getRepository: (e: { name: string }) => (repos[e.name] ??= repo(e.name)) };
  const service = new CredentialsImportService(data as never);

  beforeAll(() => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'a'.repeat(64);
  });

  // FUNC-07: an older file holds tokens encrypted with the old server's key; this server cannot open them.
  it('skips, and says so, a social token encrypted with another key', async () => {
    const other = 'v1.' + ['aaaa', 'bbbb', 'cccc'].join('.');
    const r = await service.importAll({
      exportedAt: 'now',
      summary: {},
      socialAccounts: [{ id: 's9', platform: 'telegram', accountId: 'b', accountName: 'Bot', accessToken: other }],
    } as unknown as CredentialsExportResult);
    expect(r.socialAccounts).toBe(0);
    expect(r.skipped.join()).toMatch(/connect the account again/);
  });

  it('rejects a file that is not an export', async () => {
    await expect(service.importAll({} as CredentialsExportResult)).rejects.toThrow('not an');
  });

  it('restores social accounts, encrypts refresh tokens and database AI keys, lists env-only ones', async () => {
    const file = {
      exportedAt: '2026-12-01T00:00:00Z',
      summary: {},
      socialAccounts: [
        {
          id: 's1',
          businessId: 'b',
          platform: 'instagram',
          accountName: 'Shop',
          accountId: '17',
          accessToken: 'EAAG',
          pageId: 'p',
          webhookVerifyToken: null,
          status: 'connected',
        },
        {
          id: 's2',
          businessId: 'b',
          platform: 'facebook',
          accountName: 'NoTok',
          accountId: '18',
          accessToken: '',
          pageId: null,
          webhookVerifyToken: null,
          status: 'connected',
        },
      ],
      integrations: [
        {
          id: 'i1',
          businessId: 'b',
          type: 'google_youtube',
          name: 'YT',
          status: 'connected',
          enabled: true,
          config: { refreshToken: '1//r' },
          metadata: null,
          lastError: null,
        },
      ],
      aiAndCalling: {
        telephonyPublicUrl: 'https://calls.test',
        sarvam: { apiKey: 'sk_sarvam', source: 'database', defaultGujaratiVoice: 'pooja', defaultHindiVoice: 'ritu' },
        elevenLabs: { apiKey: 'el', source: 'environment', voiceId: 'v1' },
        llm: { provider: 'groq', groqModel: 'llama', source: 'environment', groqKeyPool: [] },
      },
    } as unknown as CredentialsExportResult;

    const r = await service.importAll(file);

    expect(r.socialAccounts).toBe(1);
    expect(r.skipped).toHaveLength(1);
    const intg = saved.Integration[0] as { config: { refreshToken: string } };
    expect(decryptSecret(intg.config.refreshToken)).toBe('1//r');
    expect(r.aiSecrets).toEqual(['SARVAM_API_KEY']);
    expect(r.envOnly).toContain('ELEVENLABS_API_KEY');
    const sarvam = (saved.AiCallingSetting as Array<{ key: string; value: string }>).find(
      s => s.key === 'secret.SARVAM_API_KEY',
    );
    expect(decryptSecret(sarvam!.value)).toBe('sk_sarvam');
    expect(saved.AiCallingSetting).toContainEqual({ key: 'publicUrl', value: 'https://calls.test' });
  });
});
