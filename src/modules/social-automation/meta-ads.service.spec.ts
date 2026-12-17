import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DataSource, Repository } from 'typeorm';
import { AddMetaAdsAccounts1790200000000 } from '../../database/migrations/1790200000000-AddMetaAdsAccounts';
import { MetaAdsAccount } from './entities/meta-ads.entity';
import type { CreateAdCampaignDto } from './dto/meta-ads.dto';
import {
  MetaAdsService,
  buildTargeting,
  explainMetaError,
  fromMinorUnits,
  normalizeAdAccountId,
  summarizeInsights,
  toMinorUnits,
} from './meta-ads.service';

jest.setTimeout(20_000); // a busy machine; a test normally takes milliseconds

const TOKEN = 'EAAG-test-system-user-token-0123456789';

const baseDto = (over: Partial<CreateAdCampaignDto> = {}): CreateAdCampaignDto => ({
  name: 'Diwali leads',
  goal: 'whatsapp',
  dailyBudget: 300,
  primaryText: 'Talk to us on WhatsApp',
  headline: 'Free quote',
  imageUrl: 'https://example.com/a.jpg',
  ...over,
});

describe('Meta Ads helpers', () => {
  it('converts budgets to Meta minor units, respecting zero-decimal currencies', () => {
    expect(toMinorUnits(300, 'INR')).toBe(30000);
    expect(toMinorUnits(12.5, 'USD')).toBe(1250);
    expect(toMinorUnits(500, 'JPY')).toBe(500);
    expect(fromMinorUnits('30000', 'INR')).toBe(300);
    expect(fromMinorUnits(undefined, 'INR')).toBeNull();
  });

  it('normalises ad account ids', () => {
    expect(normalizeAdAccountId('123456')).toBe('act_123456');
    expect(normalizeAdAccountId('act_123456')).toBe('act_123456');
  });

  it('builds targeting: cities, ages, gender and placements', () => {
    const t = buildTargeting(
      baseDto({
        cities: [{ key: '1035921', name: 'Ahmedabad' }],
        ageMin: 25,
        ageMax: 45,
        gender: 'female',
        placements: 'instagram',
      }),
    );
    expect(t.geo_locations).toEqual({ cities: [{ key: '1035921', radius: 25, distance_unit: 'kilometer' }] });
    expect(t).toMatchObject({ age_min: 25, age_max: 45, genders: [2], publisher_platforms: ['instagram'] });
    expect(buildTargeting(baseDto()).geo_locations).toEqual({ countries: ['IN'] });
    expect(buildTargeting(baseDto()).publisher_platforms).toBeUndefined(); // automatic placements
  });

  it('drops age and gender for special ad categories (Meta rejects them)', () => {
    const t = buildTargeting(baseDto({ specialAdCategory: 'FINANCIAL_PRODUCTS_SERVICES', ageMin: 30, gender: 'male' }));
    expect(t.age_min).toBeUndefined();
    expect(t.genders).toBeUndefined();
  });

  it('summarises insights actions into chats, leads and link clicks', () => {
    const s = summarizeInsights({
      spend: '120.50',
      impressions: '1000',
      clicks: '40',
      actions: [
        { action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '7' },
        { action_type: 'lead', value: '3' },
        { action_type: 'onsite_conversion.lead_grouped', value: '3' }, // the same three
        { action_type: 'link_click', value: '30' },
      ],
    });
    expect(s).toMatchObject({
      spend: 120.5,
      impressions: 1000,
      clicks: 40,
      conversations: 7,
      leads: 3,
      linkClicks: 30,
    });
  });

  it('explains common Meta errors in plain words', () => {
    expect(explainMetaError({ error: { code: 190 } }, 400)).toMatch(/expired/);
    expect(explainMetaError({ error: { code: 200 } }, 403)).toMatch(/ads_management/);
    expect(
      explainMetaError({ error: { code: 100, error_user_title: 'Bad image', error_user_msg: 'Too small' } }, 400),
    ).toBe('Bad image: Too small');
  });
});

describe('MetaAdsService', () => {
  let ds: DataSource;
  let repo: Repository<MetaAdsAccount>;
  let svc: MetaAdsService;
  let calls: Array<{ method: string; url: string; body?: string; auth?: string }>;
  let responder: (method: string, url: string, body: URLSearchParams) => { status?: number; json: unknown };
  const oldKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;

  beforeAll(async () => {
    ds = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [MetaAdsAccount], migrations: [] });
    await ds.initialize();
    const qr = ds.createQueryRunner();
    await new AddMetaAdsAccounts1790200000000().up(qr);
    await new AddMetaAdsAccounts1790200000000().up(qr); // idempotent
    await qr.release();
    repo = ds.getRepository(MetaAdsAccount);
  });
  afterAll(async () => {
    await ds.destroy();
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = oldKey;
  });

  beforeEach(async () => {
    process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'unit-test-encryption-key';
    await repo.clear();
    svc = new MetaAdsService(repo);
    calls = [];
    responder = () => ({ json: {} });
    jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? init.body : undefined;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ method, url, body, auth: headers.Authorization });
      const r = responder(method, url, new URLSearchParams(body ?? url.split('?')[1] ?? ''));
      return Promise.resolve(new Response(JSON.stringify(r.json), { status: r.status ?? 200 }));
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const connectDefault = async () => {
    responder = (_m, url) =>
      url.includes('me/accounts')
        ? {
            json: {
              data: [{ id: '555', name: 'My Page', instagram_business_account: { id: '777', username: 'shop' } }],
            },
          }
        : { json: { name: 'Main ads', currency: 'INR', account_status: 1 } };
    return svc.connect('biz', { adAccountId: '123456', accessToken: TOKEN });
  };

  it('connects: verifies with Meta, encrypts the token, auto-picks the only Page, never returns the token', async () => {
    const res = await connectDefault();
    expect(res).toMatchObject({
      connected: true,
      adAccountId: 'act_123456',
      currency: 'INR',
      pageId: '555',
      instagramUserId: '777',
    });
    expect(JSON.stringify(res)).not.toContain(TOKEN);

    const row = await repo.createQueryBuilder('a').addSelect('a.accessToken').getOneOrFail();
    expect(row.accessToken).not.toContain(TOKEN);
    expect(row.accessToken.startsWith('v1.')).toBe(true);

    // The token travels in the Authorization header, never in the URL.
    expect(calls.every(c => c.auth === `Bearer ${TOKEN}` && !c.url.includes(TOKEN))).toBe(true);
  });

  it('refuses to connect without an encryption key and saves nothing', async () => {
    delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
    responder = () => ({ json: { name: 'Main', currency: 'INR', account_status: 1 } });
    await expect(svc.connect('biz', { adAccountId: '123456', accessToken: TOKEN })).rejects.toThrow(
      /GOOGLE_TOKEN_ENCRYPTION_KEY/,
    );
    expect(await repo.count()).toBe(0);
  });

  it('shows Meta errors in plain words', async () => {
    responder = () => ({ status: 400, json: { error: { code: 190, message: 'Invalid OAuth' } } });
    await expect(svc.connect('biz', { adAccountId: '123456', accessToken: TOKEN })).rejects.toThrow(/expired/);
  });

  it('will not pause or re-budget a campaign from another ad account', async () => {
    await connectDefault();
    responder = () => ({ json: { account_id: '999999', daily_budget: '30000' } });
    await expect(svc.setStatus('biz', '42', { status: 'PAUSED' })).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.setBudget('biz', '42', { dailyBudget: 500 })).rejects.toBeInstanceOf(NotFoundException);
    expect(calls.filter(c => c.method === 'POST' && c.url.endsWith('/42'))).toHaveLength(0);
    await expect(svc.setStatus('biz', '../act_1', { status: 'PAUSED' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('changes the daily budget in minor units for its own campaign', async () => {
    await connectDefault();
    responder = m =>
      m === 'GET' ? { json: { account_id: '123456', daily_budget: '30000' } } : { json: { success: true } };
    await svc.setBudget('biz', '42', { dailyBudget: 500 });
    const post = calls.find(c => c.method === 'POST' && c.url.endsWith('/42'));
    expect(new URLSearchParams(post?.body).get('daily_budget')).toBe('50000');
  });

  it('creates a WhatsApp campaign PAUSED, with WhatsApp destination and CTA', async () => {
    await connectDefault();
    let n = 0;
    responder = () => ({ json: { id: String(++n) } });
    const res = await svc.createCampaign('biz', baseDto());
    expect(res).toMatchObject({ success: true, status: 'PAUSED' });

    const posts = calls.filter(c => c.method === 'POST').map(c => ({ url: c.url, p: new URLSearchParams(c.body) }));
    const campaign = posts.find(x => x.url.endsWith('/act_123456/campaigns'))!;
    expect(campaign.p.get('status')).toBe('PAUSED');
    expect(campaign.p.get('objective')).toBe('OUTCOME_ENGAGEMENT');
    expect(campaign.p.get('daily_budget')).toBe('30000');
    const adset = posts.find(x => x.url.endsWith('/adsets'))!;
    expect(adset.p.get('destination_type')).toBe('WHATSAPP');
    expect(JSON.parse(adset.p.get('promoted_object')!)).toEqual({ page_id: '555' });
    const creative = JSON.parse(posts.find(x => x.url.endsWith('/adcreatives'))!.p.get('object_story_spec')!) as {
      link_data: { call_to_action: { type: string } };
      instagram_user_id?: string;
    };
    expect(creative.link_data.call_to_action.type).toBe('WHATSAPP_MESSAGE');
    expect(creative.instagram_user_id).toBe('777');
  });

  it('deletes the half-made campaign when a later step fails', async () => {
    await connectDefault();
    responder = (m, url) => {
      if (url.endsWith('/campaigns')) return { json: { id: '9001' } };
      if (url.endsWith('/adsets')) return { status: 400, json: { error: { code: 100, message: 'Invalid targeting' } } };
      return { json: { success: true } };
    };
    await expect(svc.createCampaign('biz', baseDto())).rejects.toThrow(/Invalid targeting/);
    expect(calls.some(c => c.method === 'DELETE' && c.url.endsWith('/9001'))).toBe(true);
  });

  it('checks the form before calling Meta', async () => {
    await connectDefault();
    calls = [];
    await expect(svc.createCampaign('biz', baseDto({ goal: 'website' }))).rejects.toThrow(/website link/);
    await expect(svc.createCampaign('biz', baseDto({ imageUrl: undefined }))).rejects.toThrow(/image/);
    await expect(svc.createCampaign('biz', baseDto({ ageMin: 50, ageMax: 30 }))).rejects.toThrow(/age/);
    expect(calls).toHaveLength(0);
  });

  it('takes the totals from Meta: one person reached twice is one person', async () => {
    await connectDefault();
    responder = (_m, url) => ({
      json: url.includes('level=account')
        ? { data: [{ reach: '100', spend: '50', impressions: '400', clicks: '4', ctr: '1' }] }
        : url.includes('/insights')
          ? { data: ['1', '2'].map(campaign_id => ({ campaign_id, reach: '100', spend: '25' })) }
          : { data: [{ id: '1' }, { id: '2' }] },
    });
    const { totals, campaigns } = await svc.campaigns('biz', 'last_7d');
    expect(campaigns.map(c => c.stats.reach)).toEqual([100, 100]);
    expect(totals).toMatchObject({ reach: 100, spend: 50 });
  });

  it('needs a connected account', async () => {
    await expect(svc.campaigns('nobody', 'last_7d')).rejects.toBeInstanceOf(NotFoundException);
    expect(await svc.status('nobody')).toEqual({ connected: false });
  });
});
