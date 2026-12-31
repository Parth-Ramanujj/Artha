import { DataSource } from 'typeorm';
import { ProviderSettingsService } from './provider-settings.service';
import { AiCallingSetting } from './entities/ai-calling-setting.entity';
import { AiCallingBusinessSetting } from './entities/ai-calling-business-setting.entity';

const SID_P = `AC${'1'.repeat(32)}`;
const SID_B = `AC${'2'.repeat(32)}`;

describe('ProviderSettingsService per business (platform keys unless the business saved its own)', () => {
  let ds: DataSource;
  let svc: ProviderSettingsService;
  const env = { ...process.env };

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'test-encryption-key';
    for (const k of Object.keys(process.env)) {
      if (/^(TWILIO_|PLIVO_|EXOTEL_|SARVAM_|DEEPGRAM_|ELEVENLABS_|CHARIOT_|LLM_API_KEY)/.test(k)) delete process.env[k];
    }
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [AiCallingSetting, AiCallingBusinessSetting],
      synchronize: true,
    });
    await ds.initialize();
    svc = new ProviderSettingsService(ds.getRepository(AiCallingSetting), ds.getRepository(AiCallingBusinessSetting));
    await svc.saveSecret('SARVAM_API_KEY', 'platform-sarvam');
    await svc.saveSecret('TWILIO_ACCOUNT_SID', SID_P);
    await svc.saveSecret('TWILIO_AUTH_TOKEN', 'platform-token');
    await svc.saveSecret('TWILIO_PHONE_NUMBER', '+15550000001');
  });
  afterEach(async () => {
    process.env = { ...env };
    await ds.destroy();
  });

  it('a business with nothing saved resolves exactly like the platform', async () => {
    expect(await svc.resolve('B')).toEqual(await svc.resolve(null));
    expect(await svc.config('B')).toEqual(await svc.config());
  });

  it("a business's own key replaces the platform's for that business only, and removing it falls back", async () => {
    await svc.saveSecret('SARVAM_API_KEY', 'b-sarvam', 'B');
    expect((await svc.resolve('B')).secrets.SARVAM_API_KEY).toBe('b-sarvam');
    expect((await svc.resolve('A')).secrets.SARVAM_API_KEY).toBe('platform-sarvam');
    expect((await svc.resolve(null)).secrets.SARVAM_API_KEY).toBe('platform-sarvam');
    await svc.saveSecret('SARVAM_API_KEY', null, 'B');
    expect((await svc.resolve('B')).secrets.SARVAM_API_KEY).toBe('platform-sarvam');
  });

  it("never mixes a business's Twilio account with the platform's token", async () => {
    await svc.saveSecret('TWILIO_ACCOUNT_SID', SID_B, 'B');
    expect((await svc.telephony('B')).twilio).toBeNull();
    await svc.saveSecret('TWILIO_AUTH_TOKEN', 'b-token', 'B');
    await svc.saveSecret('TWILIO_PHONE_NUMBER', '+15550000002', 'B');
    expect(await svc.twilio('B')).toEqual({ accountSid: SID_B, authToken: 'b-token', fromNumber: '+15550000002' });
    expect((await svc.twilio('A'))?.accountSid).toBe(SID_P);
  });

  it('reports saved, platform and missing for a business, and leaves the platform report as it was', async () => {
    await svc.saveSecret('DEEPGRAM_API_KEY', 'b-dg', 'B');
    const b = await svc.secretStatus('B');
    expect([b.DEEPGRAM_API_KEY, b.SARVAM_API_KEY, b.ELEVENLABS_API_KEY]).toEqual(['saved', 'platform', 'missing']);
    const p = await svc.secretStatus();
    expect([p.DEEPGRAM_API_KEY, p.SARVAM_API_KEY]).toEqual(['missing', 'saved']);
  });

  it('stores only the engine choices a business changed; later platform changes reach the rest', async () => {
    const merged = await svc.saveConfig({ stt: 'deepgram', notAField: 'x' }, 'B');
    expect(merged.stt).toBe('deepgram');
    const row = await ds
      .getRepository(AiCallingBusinessSetting)
      .findOneByOrFail({ businessId: 'B', key: 'providers.config' });
    expect(JSON.parse(row.value)).toEqual({ stt: 'deepgram' });
    await svc.saveConfig({ ttsGujarati: 'elevenlabs' });
    expect((await svc.config('B')).ttsGujarati).toBe('elevenlabs');
    expect((await svc.config('B')).stt).toBe('deepgram');
    expect((await svc.config('A')).stt).not.toBe('deepgram');
  });

  it('gives the Twilio callback tokens of the platform and of the business whose account sent it', async () => {
    for (const [biz, sid, token] of [
      ['B', SID_B, 'b-token'],
      ['C', `AC${'3'.repeat(32)}`, 'c-token'],
    ]) {
      await svc.saveSecret('TWILIO_ACCOUNT_SID', sid, biz);
      await svc.saveSecret('TWILIO_AUTH_TOKEN', token, biz);
      await svc.saveSecret('TWILIO_PHONE_NUMBER', '+15550000009', biz);
    }
    expect(await svc.twilioSignatureTokens(SID_B)).toEqual([
      { businessId: null, authToken: 'platform-token' },
      { businessId: 'B', authToken: 'b-token' },
    ]);
  });
});
