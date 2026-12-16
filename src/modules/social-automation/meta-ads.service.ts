import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { decryptSecret, encryptSecret } from '../integrations/google/google-token-crypto';
import { MetaAdsAccount } from './entities/meta-ads.entity';
import type {
  ConnectMetaAdsDto,
  CreateAdCampaignDto,
  SetAdCampaignBudgetDto,
  SetAdCampaignStatusDto,
  UpdateMetaAdsSettingsDto,
} from './dto/meta-ads.dto';
import { META_VERSION } from './services/meta-version';

const GRAPH = `https://graph.facebook.com/${META_VERSION}`;
const REQUEST_TIMEOUT_MS = 30_000;
const WHATSAPP_LINK = 'https://api.whatsapp.com/send';
export const DATE_PRESETS = ['today', 'yesterday', 'last_7d', 'last_30d', 'maximum'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

// Meta sends budgets in the currency's smallest unit; these currencies have no cents (Meta "offset 1").
const ZERO_DECIMAL = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
const offset = (currency: string) => (ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100);
export const toMinorUnits = (amount: number, currency: string) => Math.round(amount * offset(currency));
export const fromMinorUnits = (value: unknown, currency: string): number | null =>
  value === undefined || value === null || value === '' ? null : Number(value) / offset(currency);

export const normalizeAdAccountId = (id: string) => (id.startsWith('act_') ? id : `act_${id}`);

type GraphData = Record<string, unknown> & {
  error?: {
    message?: string;
    code?: number;
    error_subcode?: number;
    error_user_msg?: string;
    error_user_title?: string;
  };
};
type Action = { action_type?: string; value?: string };

const num = (v: unknown) => (v === undefined || v === null || v === '' ? 0 : Number(v) || 0);
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const actionTotal = (actions: unknown, types: string[]) =>
  Array.isArray(actions)
    ? (actions as Action[])
        .filter(a => a.action_type && types.includes(a.action_type))
        .reduce((s, a) => s + num(a.value), 0)
    : 0;

export interface AdStats {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  ctr: number;
  conversations: number;
  leads: number;
  linkClicks: number;
}

/** Turns one Meta insights row into the numbers the dashboard shows. */
export function summarizeInsights(row: Record<string, unknown> | undefined): AdStats {
  const actions = row?.actions;
  return {
    spend: num(row?.spend),
    impressions: num(row?.impressions),
    reach: num(row?.reach),
    clicks: num(row?.clicks),
    ctr: num(row?.ctr),
    conversations: actionTotal(actions, ['onsite_conversion.messaging_conversation_started_7d']),
    // 'lead' is Meta's own total of the other two; adding them up counts one lead twice.
    leads:
      actionTotal(actions, ['lead']) ||
      actionTotal(actions, ['onsite_conversion.lead_grouped', 'offsite_conversion.fb_pixel_lead']),
    linkClicks: actionTotal(actions, ['link_click']),
  };
}

/** Meta targeting spec from the simple form. Special ad categories may not narrow age or gender. */
export function buildTargeting(dto: CreateAdCampaignDto): Record<string, unknown> {
  const special = !!dto.specialAdCategory && dto.specialAdCategory !== 'NONE';
  const targeting: Record<string, unknown> = {
    geo_locations: dto.cities?.length
      ? { cities: dto.cities.map(c => ({ key: c.key, radius: c.radiusKm ?? 25, distance_unit: 'kilometer' })) }
      : { countries: dto.countries?.length ? dto.countries : ['IN'] },
    // Required by Meta since 2024: say explicitly whether Advantage+ audience may widen the targeting.
    targeting_automation: { advantage_audience: 0 },
  };
  if (!special) {
    targeting.age_min = dto.ageMin ?? 18;
    targeting.age_max = dto.ageMax ?? 65;
    if (dto.gender === 'male') targeting.genders = [1];
    if (dto.gender === 'female') targeting.genders = [2];
  }
  const PLATFORMS: Record<string, string[] | undefined> = {
    facebook: ['facebook'],
    instagram: ['instagram'],
    facebook_instagram: ['facebook', 'instagram'],
  };
  const platforms = PLATFORMS[dto.placements ?? 'automatic'];
  // "automatic" leaves placements to Meta (Facebook, Instagram, Messenger, and WhatsApp Status where available).
  if (platforms) targeting.publisher_platforms = platforms;
  return targeting;
}

/** Plain-language version of Meta's error, so a beginner knows what to fix. */
export function explainMetaError(data: GraphData, status: number): string {
  const e = data.error;
  const code = e?.code;
  if (code === 190)
    return 'Your Meta access token is invalid or expired. Create a new System User token in Business Settings and connect again.';
  if (code === 200 || code === 10 || code === 294 || code === 270) {
    return 'The access token is missing a permission. Give the System User the ads_management, ads_read and pages_show_list permissions and assign it your ad account and Page.';
  }
  if (code === 4 || code === 17 || code === 613 || code === 80004) {
    return 'Meta is limiting requests right now. Wait a few minutes and try again.';
  }
  const userMsg = [e?.error_user_title, e?.error_user_msg].filter(Boolean).join(': ');
  return userMsg || e?.message || `Meta returned HTTP ${status}`;
}

@Injectable()
export class MetaAdsService {
  private readonly logger = new Logger(MetaAdsService.name);

  constructor(@InjectRepository(MetaAdsAccount, 'data') private readonly accounts: Repository<MetaAdsAccount>) {}

  /** One Graph API call. The token goes in the Authorization header, never in the URL, so it stays out of logs. */
  private async call(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    token: string,
    params: Record<string, unknown> = {},
  ): Promise<GraphData> {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue;
      form.set(
        k,
        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v),
      );
    }
    const query = form.toString();
    const url = method === 'POST' || !query ? `${GRAPH}/${path}` : `${GRAPH}/${path}?${query}`;
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: method === 'POST' ? query : undefined,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new BadRequestException(
        `Could not reach Meta (${err instanceof Error ? err.message : String(err)}). Check the internet connection and try again.`,
      );
    }
    const data = (await res.json().catch(() => ({}))) as GraphData;
    if (!res.ok || data.error) throw new BadRequestException(explainMetaError(data, res.status));
    return data;
  }

  private async load(businessId: string): Promise<{ acc: MetaAdsAccount; token: string }> {
    const acc = await this.accounts
      .createQueryBuilder('a')
      .addSelect('a.accessToken')
      .where('a.businessId = :businessId', { businessId })
      .getOne();
    if (!acc) throw new NotFoundException('No Meta ad account is connected yet. Open Setup and connect one first.');
    let token: string;
    try {
      token = decryptSecret(acc.accessToken);
    } catch {
      throw new BadRequestException(
        'The saved Meta token cannot be read (the server encryption key changed). Disconnect and connect again.',
      );
    }
    return { acc, token };
  }

  private view(acc: MetaAdsAccount | null) {
    if (!acc) return { connected: false as const };
    return {
      connected: true as const,
      adAccountId: acc.adAccountId,
      accountName: acc.accountName,
      currency: acc.currency,
      pageId: acc.pageId,
      pageName: acc.pageName,
      instagramUserId: acc.instagramUserId,
      connectedAt: acc.createdAt,
    };
  }

  async status(businessId: string) {
    return this.view(await this.accounts.findOne({ where: { businessId } }));
  }

  private async listPages(token: string) {
    const data = await this.call('GET', 'me/accounts', token, {
      fields: 'id,name,instagram_business_account{id,username}',
      limit: 100,
    });
    return ((data.data as Record<string, unknown>[]) ?? []).map(p => {
      const ig = p.instagram_business_account as Record<string, unknown> | undefined;
      return {
        id: str(p.id),
        name: str(p.name),
        instagram: ig ? { id: str(ig.id), username: str(ig.username) } : null,
      };
    });
  }

  async connect(businessId: string, dto: ConnectMetaAdsDto) {
    const adAccountId = normalizeAdAccountId(dto.adAccountId.trim());
    const token = dto.accessToken.trim();
    const info = await this.call('GET', adAccountId, token, { fields: 'name,currency,account_status' });
    let encrypted: string;
    try {
      encrypted = encryptSecret(token);
    } catch {
      throw new BadRequestException(
        'The server cannot store the token safely yet. Set GOOGLE_TOKEN_ENCRYPTION_KEY (any long random text) in the server .env, restart, and try again.',
      );
    }
    // Pick the Page automatically when the token sees exactly one, so most people need no extra step.
    const pages = await this.listPages(token).catch(() => []);
    const only = pages.length === 1 ? pages[0] : null;

    const existing = await this.accounts.findOne({ where: { businessId } });
    const sameAccount = existing?.adAccountId === adAccountId;
    await this.accounts.save({
      ...(existing ? { id: existing.id } : {}),
      businessId,
      adAccountId,
      accountName: str(info.name).slice(0, 150) || adAccountId,
      currency: (str(info.currency) || 'INR').toUpperCase().slice(0, 10),
      accessToken: encrypted,
      pageId: sameAccount && existing?.pageId ? existing.pageId : (only?.id ?? null),
      pageName: sameAccount && existing?.pageId ? existing.pageName : (only?.name ?? null),
      instagramUserId: sameAccount && existing?.pageId ? existing.instagramUserId : (only?.instagram?.id ?? null),
    });
    const warning =
      num(info.account_status) === 1
        ? null
        : 'Meta shows this ad account is not active (disabled or unpaid). Check it in Ads Manager → Billing.';
    return { ...(await this.status(businessId)), warning };
  }

  async disconnect(businessId: string) {
    await this.accounts.delete({ businessId });
    return { success: true };
  }

  async pages(businessId: string) {
    const { token } = await this.load(businessId);
    return this.listPages(token);
  }

  async updateSettings(businessId: string, dto: UpdateMetaAdsSettingsDto) {
    const { acc, token } = await this.load(businessId);
    if (dto.pageId !== undefined) {
      if (!dto.pageId) {
        acc.pageId = null;
        acc.pageName = null;
      } else {
        // Only a Page this token can manage, so ads never run as someone else's Page.
        const page = (await this.listPages(token)).find(p => p.id === dto.pageId);
        if (!page)
          throw new BadRequestException(
            'This Page is not available to the token. Assign the Page to the System User in Business Settings.',
          );
        acc.pageId = page.id;
        acc.pageName = page.name.slice(0, 150);
      }
    }
    if (dto.instagramUserId !== undefined) acc.instagramUserId = dto.instagramUserId || null;
    await this.accounts.update(
      { id: acc.id },
      { pageId: acc.pageId, pageName: acc.pageName, instagramUserId: acc.instagramUserId },
    );
    return this.status(businessId);
  }

  async campaigns(businessId: string, preset: DatePreset) {
    const { acc, token } = await this.load(businessId);
    const [list, insights, account] = await Promise.all([
      // shortcut: first 200 campaigns only; add paging if an account ever has more.
      this.call('GET', `${acc.adAccountId}/campaigns`, token, {
        fields: 'id,name,objective,status,effective_status,daily_budget,lifetime_budget,created_time',
        limit: 200,
      }),
      this.call('GET', `${acc.adAccountId}/insights`, token, {
        level: 'campaign',
        date_preset: preset,
        fields: 'campaign_id,spend,impressions,reach,clicks,ctr,actions',
        limit: 500,
      }),
      // The total comes from Meta: one person reached by three campaigns is one person.
      this.call('GET', `${acc.adAccountId}/insights`, token, {
        level: 'account',
        date_preset: preset,
        fields: 'spend,impressions,reach,clicks,ctr,actions',
      }),
    ]);
    const byCampaign = new Map(
      ((insights.data as Record<string, unknown>[]) ?? []).map(r => [str(r.campaign_id), summarizeInsights(r)]),
    );
    const rows = ((list.data as Record<string, unknown>[]) ?? []).map(c => ({
      id: str(c.id),
      name: str(c.name),
      objective: str(c.objective),
      status: str(c.status),
      effectiveStatus: str(c.effective_status),
      dailyBudget: fromMinorUnits(c.daily_budget, acc.currency),
      lifetimeBudget: fromMinorUnits(c.lifetime_budget, acc.currency),
      createdAt: str(c.created_time),
      stats: byCampaign.get(str(c.id)) ?? summarizeInsights(undefined),
    }));
    const totals = summarizeInsights((account.data as Record<string, unknown>[] | undefined)?.[0]);
    return { currency: acc.currency, preset, totals, campaigns: rows };
  }

  /** Every campaign action first checks the campaign belongs to this business's ad account. */
  private async ownedCampaign(businessId: string, campaignId: string) {
    if (!/^\d{1,30}$/.test(campaignId)) throw new BadRequestException('Campaign ID must be a number');
    const { acc, token } = await this.load(businessId);
    const c = await this.call('GET', campaignId, token, { fields: 'account_id,daily_budget,lifetime_budget' });
    if (`act_${str(c.account_id)}` !== acc.adAccountId)
      throw new NotFoundException('Campaign not found in your ad account');
    return { acc, token, campaign: c };
  }

  async setStatus(businessId: string, campaignId: string, dto: SetAdCampaignStatusDto) {
    const { token } = await this.ownedCampaign(businessId, campaignId);
    await this.call('POST', campaignId, token, { status: dto.status });
    return { success: true, status: dto.status };
  }

  async setBudget(businessId: string, campaignId: string, dto: SetAdCampaignBudgetDto) {
    const { acc, token, campaign } = await this.ownedCampaign(businessId, campaignId);
    if (!campaign.daily_budget) {
      throw new BadRequestException(
        campaign.lifetime_budget
          ? 'This campaign has a total (lifetime) budget, not a daily one. Change it in Ads Manager.'
          : 'This campaign keeps its budget on each ad set. Change it in Ads Manager.',
      );
    }
    await this.call('POST', campaignId, token, { daily_budget: toMinorUnits(dto.dailyBudget, acc.currency) });
    return { success: true, dailyBudget: dto.dailyBudget };
  }

  /** The ads in a campaign with Meta's review result, so a rejected ad shows why. */
  async campaignAds(businessId: string, campaignId: string) {
    const { token } = await this.ownedCampaign(businessId, campaignId);
    const data = await this.call('GET', `${campaignId}/ads`, token, {
      fields: 'id,name,effective_status,ad_review_feedback',
      limit: 100,
    });
    return ((data.data as Record<string, unknown>[]) ?? []).map(a => {
      const feedback = (a.ad_review_feedback as { global?: Record<string, string> } | undefined)?.global ?? {};
      return {
        id: str(a.id),
        name: str(a.name),
        effectiveStatus: str(a.effective_status),
        rejectionReasons: Object.entries(feedback).map(([k, v]) => `${k}: ${v}`),
      };
    });
  }

  async searchLocations(businessId: string, q: string) {
    const query = q.trim().slice(0, 100);
    if (query.length < 2) return [];
    const { token } = await this.load(businessId);
    const data = await this.call('GET', 'search', token, {
      type: 'adgeolocation',
      q: query,
      location_types: ['city'],
      limit: 10,
    });
    return ((data.data as Record<string, unknown>[]) ?? []).map(l => ({
      key: str(l.key),
      name: str(l.name),
      region: str(l.region),
      country: str(l.country_name || l.country_code),
    }));
  }

  /**
   * Builds campaign → ad set → creative → ad. The campaign is created PAUSED, so nothing is spent until the
   * user presses Start. If any later step fails, the half-made campaign is deleted.
   */
  async createCampaign(businessId: string, dto: CreateAdCampaignDto) {
    if (dto.goal === 'website' && !dto.websiteUrl)
      throw new BadRequestException('Add the website link people should open');
    if (!dto.imageBase64 && !dto.imageUrl) throw new BadRequestException('Add an image for the ad');
    if ((dto.ageMin ?? 18) > (dto.ageMax ?? 65))
      throw new BadRequestException('Minimum age must be lower than maximum age');
    if (dto.startTime && dto.endTime && new Date(dto.endTime) <= new Date(dto.startTime)) {
      throw new BadRequestException('End date must be after the start date');
    }
    const { acc, token } = await this.load(businessId);
    if (!acc.pageId) throw new BadRequestException('Choose the Facebook Page your ads run as (Setup → Page) first.');

    const whatsapp = dto.goal === 'whatsapp';
    const special = dto.specialAdCategory && dto.specialAdCategory !== 'NONE' ? dto.specialAdCategory : null;

    let imageHash: string | undefined;
    if (dto.imageBase64) {
      const up = await this.call('POST', `${acc.adAccountId}/adimages`, token, {
        bytes: dto.imageBase64.replace(/\s/g, ''),
      });
      const first = Object.values((up.images as Record<string, { hash?: string }>) ?? {})[0];
      imageHash = first?.hash;
      if (!imageHash) throw new BadRequestException('Meta did not accept the image. Try a JPG or PNG.');
    }

    const campaign = await this.call('POST', `${acc.adAccountId}/campaigns`, token, {
      name: dto.name,
      objective: whatsapp ? 'OUTCOME_ENGAGEMENT' : 'OUTCOME_TRAFFIC',
      status: 'PAUSED',
      special_ad_categories: special ? [special] : [],
      special_ad_category_country: special ? (dto.countries?.length ? dto.countries : ['IN']) : undefined,
      daily_budget: toMinorUnits(dto.dailyBudget, acc.currency),
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
    });
    const campaignId = str(campaign.id);

    try {
      const adSet = await this.call('POST', `${acc.adAccountId}/adsets`, token, {
        name: `${dto.name} – audience`,
        campaign_id: campaignId,
        status: 'ACTIVE',
        billing_event: 'IMPRESSIONS',
        optimization_goal: whatsapp ? 'CONVERSATIONS' : 'LINK_CLICKS',
        destination_type: whatsapp ? 'WHATSAPP' : 'WEBSITE',
        promoted_object: whatsapp ? { page_id: acc.pageId } : undefined,
        targeting: buildTargeting(dto),
        start_time: dto.startTime,
        end_time: dto.endTime,
      });

      const linkData: Record<string, unknown> = {
        link: whatsapp ? WHATSAPP_LINK : dto.websiteUrl,
        message: dto.primaryText,
        name: dto.headline,
        ...(imageHash ? { image_hash: imageHash } : { picture: dto.imageUrl }),
        call_to_action: whatsapp
          ? { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } }
          : { type: dto.callToAction ?? 'LEARN_MORE', value: { link: dto.websiteUrl } },
      };
      const creative = await this.call('POST', `${acc.adAccountId}/adcreatives`, token, {
        name: `${dto.name} – creative`,
        object_story_spec: {
          page_id: acc.pageId,
          ...(acc.instagramUserId ? { instagram_user_id: acc.instagramUserId } : {}),
          link_data: linkData,
        },
      });

      const ad = await this.call('POST', `${acc.adAccountId}/ads`, token, {
        name: dto.name,
        adset_id: str(adSet.id),
        creative: { creative_id: str(creative.id) },
        status: 'ACTIVE',
      });
      return { success: true, campaignId, adSetId: str(adSet.id), adId: str(ad.id), status: 'PAUSED' };
    } catch (err) {
      await this.call('DELETE', campaignId, token).catch(cleanupErr =>
        this.logger.warn(`Could not delete half-made campaign ${campaignId}: ${String(cleanupErr)}`),
      );
      throw err;
    }
  }
}
