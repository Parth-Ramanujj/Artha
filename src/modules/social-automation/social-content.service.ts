import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { AiService } from '../ai/ai.service';
import { fence, parseJson, UNTRUSTED_RULE } from '../sales-agent/sales-rules';
import { SocialAccount, SocialContentPlan, SocialMediaInsight } from './entities/social-automation.entity';
import { withHtmlPage } from './services/headless';
import { SocialAiMediaService } from './social-ai-media.service';
import {
  assembleCaption,
  cleanHashtags,
  cleanPlan,
  complianceNotes,
  CREATIVE_SIZE,
  creativeHtml,
  festivalsIn,
  LANGUAGE_RULES,
  MIN_HASHTAGS,
  type ContentLanguage,
  type ContentProductType,
  type ContentProfile,
  type CreativeShape,
  type PlanItem,
} from './social-content.builder';
import { buildReportData, localDate, shift } from './social-report.builder';

const TZ = () => process.env.REPORT_TIMEZONE || 'Asia/Kolkata';
const LANGUAGES: ContentLanguage[] = ['gu', 'gu-latn', 'hi', 'en'];

/** Rules every AI answer here follows: the spec's content rules, in one place. */
const CONTENT_RULES = [
  'You write Instagram content for a small business, for a social media agency.',
  'Never invent prices, discounts, offers, guarantees, statistics, awards, testimonials or contact details: use only facts in the business info.',
  'No medical, health, financial or legal claims. No fake urgency. Nothing that copies another brand or creator.',
  'Respectful of every religion and community; festival posts greet, they do not mock or sell aggressively.',
  UNTRUSTED_RULE,
].join('\n');

export interface CaptionPack {
  caption: string;
  cta: string;
  hashtags: string[];
  /** Caption + CTA + hashtags, cut to Instagram's 2,200 characters. */
  full: string;
  /** Image alt text (Instagram's alt_text; images only, not reels or stories). */
  altText: string | null;
  reelScript: {
    hook: string;
    scenes: { seconds: string; shot: string; onScreenText: string; voiceover: string }[];
    cta: string;
  } | null;
  notes: string[];
}

/** Instagram usernames: lower case, no @, letters/digits/._ up to 30, at most 10. */
export function cleanUsernames(input: unknown): string[] {
  const list = Array.isArray(input) ? input : [];
  const names = list.map(u => (typeof u === 'string' ? u.trim().replace(/^@/, '').toLowerCase() : ''));
  return [...new Set(names.filter(u => /^[a-z0-9._]{1,30}$/.test(u)))].slice(0, 10);
}

export function readProfile(raw: string | null | undefined): ContentProfile {
  try {
    const p = JSON.parse(raw || '{}') as ContentProfile;
    return p && typeof p === 'object' ? p : {};
  } catch {
    return {};
  }
}

/** Content planner, caption packs, reel scripts and brand creatives for Instagram accounts. */
@Injectable()
export class SocialContentService {
  constructor(
    @InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>,
    @InjectRepository(SocialMediaInsight, 'data') private readonly insightRepo: Repository<SocialMediaInsight>,
    @InjectRepository(SocialContentPlan, 'data') private readonly planRepo: Repository<SocialContentPlan>,
    private readonly ai: AiService,
    private readonly aiMedia: SocialAiMediaService,
  ) {}

  private async account(businessId: string, accountId: string): Promise<SocialAccount> {
    const account = await this.accountRepo.findOne({ where: { id: accountId, businessId, platform: 'instagram' } });
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }

  private async ask(prompt: string, maxTokens: number): Promise<string> {
    try {
      return (
        await this.ai.complete(
          [
            { role: 'system', content: CONTENT_RULES },
            { role: 'user', content: prompt },
          ],
          { maxTokens, temperature: 0.7 },
        )
      ).content;
    } catch (err) {
      throw new ServiceUnavailableException(`AI is not available: ${(err as Error).message}`);
    }
  }

  private static brief(p: ContentProfile): string {
    return fence(
      [
        `Business: ${p.businessInfo || '(not given)'}`,
        `Goals: ${p.goals || '(not given)'}`,
        `Audience: ${p.audience || '(not given)'}`,
        `Brand voice: ${p.brandVoice || 'friendly and simple'}`,
      ].join('\n'),
      'business-profile',
    );
  }

  // ── Profile ──

  async getProfile(businessId: string, accountId: string): Promise<ContentProfile> {
    return readProfile((await this.account(businessId, accountId)).contentProfile);
  }

  async saveProfile(businessId: string, accountId: string, input: ContentProfile): Promise<ContentProfile> {
    const account = await this.account(businessId, accountId);
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
    const profile: ContentProfile = {
      businessInfo: text(input.businessInfo, 2000),
      goals: text(input.goals, 500),
      audience: text(input.audience, 500),
      brandVoice: text(input.brandVoice, 300),
      language: LANGUAGES.includes(input.language as ContentLanguage) ? input.language : 'gu-latn',
      festivals: text(input.festivals, 3000),
      brandColor: /^#[0-9a-f]{6}$/i.test(input.brandColor ?? '') ? input.brandColor : undefined,
      competitors: cleanUsernames(input.competitors),
    };
    await this.accountRepo.update(account.id, { contentProfile: JSON.stringify(profile) });
    return profile;
  }

  // ── Monthly planner ──

  /** What has worked on this account in the last 90 days (from Phase 2 analytics), for the planner. */
  private async whatWorks(account: SocialAccount, now: Date) {
    const today = localDate(now, TZ());
    const since = shift(today, -90);
    const rows = await this.insightRepo.find({
      where: { accountId: account.id, postedAt: MoreThanOrEqual(new Date(`${since}T00:00:00Z`)) },
    });
    const posts = rows.map(r => ({
      productType: r.productType,
      caption: r.caption,
      permalink: r.permalink,
      postedAt: r.postedAt,
      metrics: JSON.parse(r.metrics || '{}') as Record<string, number | null>,
    }));
    const range = { start: since, end: today, previousStart: since, previousEnd: since };
    const d = buildReportData({ period: 'month', range, days: [], posts, history: posts, tz: TZ() });
    return { bestType: d.bestType, bestDay: d.bestDay, bestHour: d.bestHour, byType: d.byType, posts: posts.length };
  }

  async plan(businessId: string, accountId: string, month: string, postsPerWeek = 4, now = new Date()) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new BadRequestException('month must be YYYY-MM');
    const account = await this.account(businessId, accountId);
    const profile = readProfile(account.contentProfile);
    const festivals = festivalsIn(month, profile.festivals);
    const works = await this.whatWorks(account, now);
    const prompt = [
      `Make an Instagram content calendar for ${month}: about ${postsPerWeek} feed posts or reels a week, plus a story on busy days.`,
      SocialContentService.brief(profile),
      `Days in this month you may use (use these names exactly; do not add other festivals or move these): ${
        festivals.map(f => `${f.date} ${f.name}`).join('; ') || 'none'
      }`,
      works.posts >= 6
        ? `From this account's own last 90 days: best type ${works.bestType ?? 'unknown'}, best day ${works.bestDay?.weekday ?? 'unknown'}, best hour ${works.bestHour?.hour ?? 'unknown'}:00. Lean on what works but keep variety.`
        : 'Not enough past posts to know what works yet: mix FEED and REELS, post in the evening.',
      'Return ONLY a JSON array; each item {"date":"YYYY-MM-DD","time":"HH:MM","productType":"FEED"|"REELS"|"STORY","topic":"short title","idea":"one or two sentences: what to show and say","festival":"exact name from the list, or null"}.',
      `Write topic and idea in English so the agency can read it.`,
    ].join('\n\n');
    const items = cleanPlan(parseJson<unknown>(await this.ask(prompt, 3000)), month, festivals);
    if (!items.length) throw new ServiceUnavailableException('The AI did not return a usable plan. Try again.');
    const existing = await this.planRepo.findOne({ where: { accountId: account.id, month } });
    const saved = await this.planRepo.save({
      ...(existing ?? {}),
      businessId,
      accountId: account.id,
      month,
      items: JSON.stringify(items),
    });
    return { month, items, festivals, basedOn: works, createdAt: saved.createdAt };
  }

  async getPlan(businessId: string, accountId: string, month: string) {
    const account = await this.account(businessId, accountId);
    const plan = await this.planRepo.findOne({ where: { accountId: account.id, month } });
    const profile = readProfile(account.contentProfile);
    return {
      month,
      items: plan ? (JSON.parse(plan.items) as PlanItem[]) : [],
      festivals: festivalsIn(month, profile.festivals),
      createdAt: plan?.createdAt ?? null,
    };
  }

  // ── Trend ideas ──

  /**
   * Topic and format ideas from the account's own best posts of the last 90 days and the agency's notes
   * (trends they saw, news, a hashtag search). Nothing is scraped from Instagram.
   */
  async trendIdeas(businessId: string, accountId: string, notes = '', now = new Date()) {
    const account = await this.account(businessId, accountId);
    const profile = readProfile(account.contentProfile);
    const works = await this.whatWorks(account, now);
    const since = new Date(now.getTime() - 90 * 24 * 3600_000);
    const rows = await this.insightRepo.find({ where: { accountId: account.id, postedAt: MoreThanOrEqual(since) } });
    const score = (raw: string) => {
      const m = JSON.parse(raw || '{}') as Record<string, number | null>;
      return m.total_interactions ?? (m.likes ?? 0) + (m.comments ?? 0) + (m.shares ?? 0) + (m.saved ?? 0);
    };
    const top = rows
      .sort((a, b) => score(b.metrics) - score(a.metrics))
      .slice(0, 5)
      .map(r => `${r.productType}: ${(r.caption ?? '(no caption)').slice(0, 300)}`);
    const prompt = [
      'Suggest 8 fresh Instagram post ideas for this business.',
      SocialContentService.brief(profile),
      top.length
        ? `This account's best posts of the last 90 days (most engagement first):\n${fence(top.join('\n'), 'top-posts')}`
        : 'No past post data yet.',
      works.posts >= 6 ? `Best format lately: ${works.bestType ?? 'unknown'}.` : '',
      notes.trim()
        ? `Trends and notes from the agency:\n${fence(notes.trim().slice(0, 3000), 'agency-notes')}`
        : 'No agency notes: build on the best posts and the season.',
      'Do not quote statistics, prices or offers. "why" says which best post or note the idea builds on.',
      'Return ONLY a JSON array; each item {"topic":"short title","format":"FEED"|"REELS"|"STORY"|"CAROUSEL","idea":"one or two sentences","why":"one short sentence"}. Write in English.',
    ]
      .filter(Boolean)
      .join('\n\n');
    const raw = parseJson<unknown>(await this.ask(prompt, 1500));
    const formats = ['FEED', 'REELS', 'STORY', 'CAROUSEL'];
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const ideas = (Array.isArray(raw) ? raw : [])
      .map(i => i as Record<string, unknown>)
      .map(i => ({
        topic: str(i.topic, 120),
        format: formats.includes(str(i.format, 10).toUpperCase()) ? str(i.format, 10).toUpperCase() : 'FEED',
        idea: str(i.idea, 500),
        why: str(i.why, 300),
      }))
      .filter(i => i.topic && i.idea)
      .slice(0, 10);
    if (!ideas.length) throw new ServiceUnavailableException('The AI did not return usable ideas. Try again.');
    return { ideas, basedOn: { topPosts: top.length, notes: !!notes.trim() } };
  }

  // ── Captions, hashtags, alt text, reel script ──

  async captionPack(
    businessId: string,
    accountId: string,
    input: { topic: string; productType?: ContentProductType; language?: ContentLanguage },
  ): Promise<CaptionPack> {
    const account = await this.account(businessId, accountId);
    const profile = readProfile(account.contentProfile);
    const type = input.productType ?? 'FEED';
    const language = input.language ?? profile.language ?? 'gu-latn';
    const reel = type === 'REELS';
    const prompt = [
      `Write an Instagram ${type === 'FEED' ? 'image post' : type === 'REELS' ? 'reel' : 'story'} about:`,
      fence(input.topic, 'post-topic'),
      SocialContentService.brief(profile),
      `${LANGUAGE_RULES[language]} Hashtags may mix English and the language.`,
      'Return ONLY JSON: {"caption":"strong first line, 40-120 words, short lines, 2-4 emojis, no hashtags","cta":"one short call to action","hashtags":["8 to 12 relevant hashtags, mix of broad and local"]' +
        (type === 'FEED'
          ? ',"altText":"in English: what the image shows, for blind users, under 300 characters"'
          : '') +
        (reel
          ? ',"reelScript":{"hook":"first 2 seconds","scenes":[{"seconds":"0-3","shot":"what to film","onScreenText":"short text","voiceover":"what to say"}],"cta":"last line"}'
          : '') +
        '}',
      reel ? 'The reel is 15 to 30 seconds, 4 to 6 scenes, filmed on a phone by the business.' : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const raw = parseJson<Record<string, unknown>>(await this.ask(prompt, reel ? 1500 : 900));
    const caption = typeof raw?.caption === 'string' ? raw.caption.trim() : '';
    if (!caption) throw new ServiceUnavailableException('The AI did not return a caption. Try again.');
    const cta = typeof raw?.cta === 'string' ? raw.cta.trim().slice(0, 200) : '';
    const hashtags = cleanHashtags(raw?.hashtags);
    const notes = complianceNotes(input.topic, type);
    if (hashtags.length < MIN_HASHTAGS)
      notes.push(`Only ${hashtags.length} hashtags came back: add a few of your own.`);
    return {
      caption,
      cta,
      hashtags,
      full: assembleCaption(caption, cta, hashtags),
      altText: type === 'FEED' && typeof raw?.altText === 'string' ? raw.altText.trim().slice(0, 1000) : null,
      reelScript: reel ? SocialContentService.reelScript(raw?.reelScript) : null,
      notes,
    };
  }

  private static reelScript(v: unknown): CaptionPack['reelScript'] {
    if (!v || typeof v !== 'object') return null;
    const r = v as Record<string, unknown>;
    const s = (x: unknown) => (typeof x === 'string' ? x.trim().slice(0, 300) : '');
    const scenes = (Array.isArray(r.scenes) ? (r.scenes as Record<string, unknown>[]) : []).slice(0, 10).map(x => ({
      seconds: s(x?.seconds),
      shot: s(x?.shot),
      onScreenText: s(x?.onScreenText),
      voiceover: s(x?.voiceover),
    }));
    return scenes.length ? { hook: s(r.hook), scenes, cta: s(r.cta) } : null;
  }

  // ── Brand creative from the client's own photo ──

  async creative(
    businessId: string,
    accountId: string,
    input: { photo: string; logo?: string; headline: string; subline?: string; shape?: CreativeShape },
    origin = '',
  ): Promise<{ url: string }> {
    const account = await this.account(businessId, accountId);
    const profile = readProfile(account.contentProfile);
    const shape = input.shape ?? 'portrait';
    const html = creativeHtml({ ...input, shape, brandColor: profile.brandColor });
    if (!html.includes('class="photo" src="data:'))
      throw new BadRequestException('photo must be a PNG, JPEG or WebP image');
    const [width, height] = CREATIVE_SIZE[shape];
    const jpg = await withHtmlPage(html, { width, height }, async page =>
      Buffer.from(await page.screenshot({ type: 'jpeg', quality: 90 })),
    );
    return { url: await this.aiMedia.hostImage(jpg, 'jpg', origin) };
  }
}
