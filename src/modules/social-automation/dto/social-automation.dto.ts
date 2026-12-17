import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';
import { IMAGE_PROVIDER_CHOICES, type ImageProviderChoice } from '../social-ai-providers';
const CONTENT_LANGUAGES = ['gu', 'gu-latn', 'hi', 'en'] as const;
import type { RuleMatchType, SocialMediaType, SocialPlatform } from '../entities/social-automation.entity';

const PLATFORMS = ['instagram', 'facebook'] as const;
/** Platforms comment rules and posts can target (YouTube has comments and video uploads but no DMs). */
const RULE_PLATFORMS = [...PLATFORMS, 'youtube'] as const;
/** X publishes text posts only; it has no comments or DMs here. */
const POST_PLATFORMS = [...RULE_PLATFORMS, 'x', 'linkedin'] as const;
const MEDIA_TYPES = ['IMAGE', 'VIDEO'] as const;
const META_ID = /^\d{5,30}$/;
const httpsUrl = { protocols: ['https'], require_protocol: true };

export class CreateSocialAccountDto {
  @ApiProperty({ enum: [...PLATFORMS, 'telegram', 'youtube', 'x'] })
  @IsIn([...PLATFORMS, 'telegram', 'youtube', 'x'])
  platform: SocialPlatform;

  @ApiPropertyOptional({ example: 'My Brand Instagram' })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  accountName?: string;

  @ApiPropertyOptional({
    example: '17841400000000000',
    description: 'Instagram Business account ID or Facebook Page ID. Not needed for Telegram (read from the bot).',
  })
  @ValidateIf(
    (o: CreateSocialAccountDto) => o.platform !== 'telegram' && o.platform !== 'youtube' && o.platform !== 'x',
  )
  @Matches(META_ID, { message: 'accountId must be the numeric Meta ID' })
  accountId: string;

  @ApiPropertyOptional({
    description: 'Meta Page access token, or the Telegram bot token from @BotFather (never returned). Not for YouTube.',
  })
  @ValidateIf((o: CreateSocialAccountDto) => o.platform !== 'youtube')
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  accessToken: string;

  @ApiPropertyOptional({ description: 'X only: API key (consumer key). The access token goes in accessToken.' })
  @ValidateIf((o: CreateSocialAccountDto) => o.platform === 'x')
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  apiKey?: string;

  @ApiPropertyOptional({ description: 'X only: API key secret (consumer secret)' })
  @ValidateIf((o: CreateSocialAccountDto) => o.platform === 'x')
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  apiSecret?: string;

  @ApiPropertyOptional({ description: 'X only: access token secret' })
  @ValidateIf((o: CreateSocialAccountDto) => o.platform === 'x')
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  accessTokenSecret?: string;

  @ApiPropertyOptional({ description: 'YouTube only: id of the connected google_youtube integration' })
  @IsUUID()
  @IsOptional()
  integrationId?: string;

  @ApiPropertyOptional({ description: 'Facebook Page linked to the Instagram account (required for Instagram)' })
  @Matches(META_ID, { message: 'pageId must be the numeric Facebook Page ID' })
  @IsOptional()
  pageId?: string;

  @ApiPropertyOptional({ description: 'Webhook verify token to enter in the Meta app. Generated when empty.' })
  @IsString()
  @IsOptional()
  @MaxLength(150)
  webhookVerifyToken?: string;

  @ApiPropertyOptional({ description: 'AI chatbot answers DMs that no rule answered', default: false })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  aiAutoReply?: boolean;
}

export class UpdateSocialAccountDto extends PartialType(CreateSocialAccountDto) {
  @ApiPropertyOptional({ enum: ['connected', 'disconnected'] })
  @IsIn(['connected', 'disconnected'])
  @IsOptional()
  status?: 'connected' | 'disconnected';

  @ApiPropertyOptional({ description: 'Test mode: automated replies, DMs and scheduled posts are logged, not sent' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'Instagram/Facebook posts wait for a person to approve them before publishing' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  requireApproval?: boolean;

  @ApiPropertyOptional({ description: 'Stop every send and publish on this account' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  paused?: boolean;

  @ApiPropertyOptional({ description: 'Most automated comment replies per day', minimum: 0, maximum: 5000 })
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(5000)
  @IsOptional()
  dailyReplyCap?: number;

  @ApiPropertyOptional({ description: 'Most automated DMs per day', minimum: 0, maximum: 5000 })
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(5000)
  @IsOptional()
  dailyDmCap?: number;
}

export class SocialReportSettingsDto {
  @ApiPropertyOptional({ description: 'Make and send weekly and monthly reports by themselves' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @ApiPropertyOptional({ enum: ['gu', 'en'], description: 'gu = Gujarati in Latin letters (default), en = English' })
  @IsIn(['gu', 'en'])
  @IsOptional()
  language?: 'gu' | 'en';

  @ApiPropertyOptional({
    type: [String],
    description: 'Email addresses the report goes to (sent through the email integration)',
  })
  @IsArray()
  @ArrayMaxSize(10)
  @IsEmail({}, { each: true })
  @IsOptional()
  emails?: string[];

  @ApiPropertyOptional({ description: 'Telegram chat id the connected bot sends the report to' })
  @IsString()
  @MaxLength(40)
  @Matches(/^-?\d+$|^@\w+$/, { message: 'telegramChatId must be a numeric chat id or @channel' })
  @IsOptional()
  telegramChatId?: string;
}

export class SocialContentProfileDto {
  @ApiPropertyOptional({ description: 'What the business sells, where, prices it allows the AI to mention' })
  @IsString()
  @MaxLength(2000)
  @IsOptional()
  businessInfo?: string;

  @ApiPropertyOptional()
  @IsString()
  @MaxLength(500)
  @IsOptional()
  goals?: string;

  @ApiPropertyOptional()
  @IsString()
  @MaxLength(500)
  @IsOptional()
  audience?: string;

  @ApiPropertyOptional({ example: 'warm, simple, family-friendly' })
  @IsString()
  @MaxLength(300)
  @IsOptional()
  brandVoice?: string;

  @ApiPropertyOptional({ enum: CONTENT_LANGUAGES })
  @IsIn(CONTENT_LANGUAGES)
  @IsOptional()
  language?: (typeof CONTENT_LANGUAGES)[number];

  @ApiPropertyOptional({ description: 'One per line: "YYYY-MM-DD Name", e.g. "2026-11-08 Diwali"' })
  @IsString()
  @MaxLength(3000)
  @IsOptional()
  festivals?: string;

  @ApiPropertyOptional({ example: '#c2410c' })
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'brandColor must look like #c2410c' })
  @IsOptional()
  brandColor?: string;

  @ApiPropertyOptional({ type: [String], description: 'Competitor Instagram usernames (Business/Creator), up to 10' })
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(31, { each: true })
  @IsOptional()
  competitors?: string[];
}

export class SocialTrendIdeasDto {
  @ApiPropertyOptional({ description: 'Trends, news or hashtag findings the agency noticed' })
  @IsString()
  @MaxLength(3000)
  @IsOptional()
  notes?: string;
}

export class SocialHashtagDto {
  @ApiProperty({ example: 'suratfood' })
  @IsString()
  @MaxLength(101)
  hashtag: string;
}

export class SocialContentPlanDto {
  @ApiProperty({ example: '2027-01' })
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM' })
  month: string;

  @ApiPropertyOptional({ default: 4 })
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(14)
  @IsOptional()
  postsPerWeek?: number;
}

export class SocialCaptionPackDto {
  @ApiProperty({ example: 'New Diwali sweets box, 12 pieces' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  topic: string;

  @ApiPropertyOptional({ enum: ['FEED', 'REELS', 'STORY'] })
  @IsIn(['FEED', 'REELS', 'STORY'])
  @IsOptional()
  productType?: 'FEED' | 'REELS' | 'STORY';

  @ApiPropertyOptional({ enum: CONTENT_LANGUAGES })
  @IsIn(CONTENT_LANGUAGES)
  @IsOptional()
  language?: (typeof CONTENT_LANGUAGES)[number];
}

export class SocialCreativeDto {
  @ApiProperty({ description: "The client's own photo as a data: URL (PNG, JPEG or WebP)" })
  @IsString()
  @Matches(/^data:image\/(png|jpeg|webp);base64,/, { message: 'photo must be a PNG, JPEG or WebP data URL' })
  @MaxLength(15_000_000)
  photo: string;

  @ApiPropertyOptional({ description: 'Logo as a data: URL' })
  @IsString()
  @Matches(/^data:image\/(png|jpeg|webp);base64,/, { message: 'logo must be a PNG, JPEG or WebP data URL' })
  @MaxLength(3_000_000)
  @IsOptional()
  logo?: string;

  @ApiProperty({ example: 'Diwali sweets are here' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  headline: string;

  @ApiPropertyOptional()
  @IsString()
  @MaxLength(120)
  @IsOptional()
  subline?: string;

  @ApiPropertyOptional({ enum: ['square', 'portrait', 'story'] })
  @IsIn(['square', 'portrait', 'story'])
  @IsOptional()
  shape?: 'square' | 'portrait' | 'story';
}

export class SocialPostDecisionDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  decision: 'approve' | 'reject';

  @ApiPropertyOptional({ description: 'What to change (needed when rejecting)' })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  note?: string;

  @ApiPropertyOptional({ description: 'updatedAt of the post as you read it; 409 when the post changed since' })
  @IsDateString({ strict: true })
  @IsOptional()
  updatedAt?: string;
}

export class SocialAgentSettingsDto {
  @ApiPropertyOptional({ description: 'Instagram/Facebook: the comment agent answers comments instead of the rules' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  commentAgent?: boolean;

  @ApiPropertyOptional({
    enum: ['auto', 'approval'],
    description: 'approval (default): every reply waits for a person',
  })
  @IsIn(['auto', 'approval'])
  @IsOptional()
  replyMode?: 'auto' | 'approval';

  @ApiPropertyOptional({ description: 'The only facts the AI may use: products, prices, timings, policies, contact' })
  @IsString()
  @MaxLength(8000)
  @IsOptional()
  knowledgeBase?: string;

  @ApiPropertyOptional({ description: 'Public reply to price/order questions; {username} is filled in' })
  @IsString()
  @MaxLength(300)
  @IsOptional()
  leadReply?: string;

  @ApiPropertyOptional({ description: 'The one private reply inviting them to DM; {username} is filled in' })
  @IsString()
  @MaxLength(900)
  @IsOptional()
  leadDm?: string;

  @ApiPropertyOptional({ description: 'Hide spam and abusive comments (never deleted). Default on.' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  hideSpam?: boolean;

  @ApiPropertyOptional({ description: 'The DM agent answers DMs from the knowledge base and collects lead details' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  dmAgent?: boolean;

  @ApiPropertyOptional({ type: [String], description: 'Up to 4 ice breaker questions (Meta limit)' })
  @IsArray()
  @ArrayMaxSize(4)
  @IsString({ each: true })
  @MaxLength(80, { each: true })
  @IsOptional()
  iceBreakers?: string[];

  @ApiPropertyOptional({ description: 'Google Sheet id that gets a row for each DM lead with a phone number' })
  @Matches(/^[\w-]{10,100}$/, { message: 'Enter a valid spreadsheet ID' })
  @IsOptional()
  leadsSheetId?: string;
}

export class SocialCommentSendDto {
  @ApiPropertyOptional({ description: 'The reply to send; empty sends the draft as it is' })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  text?: string;
}

export class GenerateSocialReportDto {
  @ApiProperty({ enum: ['week', 'month'] })
  @IsIn(['week', 'month'])
  period: 'week' | 'month';
}

export class SetSocialPausedDto {
  @ApiProperty({ description: 'true pauses every account of the business, false resumes them' })
  @ToStrictBoolean()
  @IsBoolean()
  paused: boolean;
}

export class CreateSocialPostDto {
  @ApiPropertyOptional({
    description: 'Connected account to publish with. Defaults to the first connected account of the platform.',
  })
  @IsUUID()
  @IsOptional()
  accountId?: string;

  @ApiProperty({ enum: POST_PLATFORMS })
  @IsIn(POST_PLATFORMS)
  platform: SocialPlatform;

  @ApiProperty({ example: 'Check out our new launch! #innovation' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2200)
  caption: string;

  @ApiPropertyOptional({
    description: 'Public HTTPS image or video URL that Meta or YouTube can download. Not used for X (text only).',
  })
  @ValidateIf((o: CreateSocialPostDto) => o.platform !== 'x' && o.platform !== 'linkedin')
  @IsUrl(httpsUrl)
  @MaxLength(2000)
  mediaUrl?: string;

  @ApiPropertyOptional({ enum: MEDIA_TYPES, default: 'IMAGE' })
  @IsIn(MEDIA_TYPES)
  @IsOptional()
  mediaType?: SocialMediaType;

  @ApiPropertyOptional({ description: 'ISO date-time to publish at. Empty saves a draft.' })
  @IsDateString()
  @IsOptional()
  scheduledAt?: string;

  @ApiPropertyOptional({ enum: ['feed', 'story'], description: 'Instagram only: story publishes as a 24-hour story' })
  @IsIn(['feed', 'story'])
  @IsOptional()
  placement?: 'feed' | 'story';

  @ApiPropertyOptional({ description: 'Instagram image alt text for blind users (images in the feed only)' })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  altText?: string;

  @ApiPropertyOptional({ description: 'Publish to Meta right away' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  publishNow?: boolean;
}

export class UpdateSocialPostDto {
  @ApiPropertyOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(2200)
  @IsOptional()
  caption?: string;

  @ApiPropertyOptional()
  @IsUrl(httpsUrl)
  @MaxLength(2000)
  @IsOptional()
  mediaUrl?: string;

  @ApiPropertyOptional({ enum: MEDIA_TYPES })
  @IsIn(MEDIA_TYPES)
  @IsOptional()
  mediaType?: SocialMediaType;

  @ApiPropertyOptional({ description: 'ISO date-time, or null to unschedule' })
  @IsDateString()
  @IsOptional()
  scheduledAt?: string | null;

  @ApiPropertyOptional({ enum: ['draft', 'scheduled'] })
  @IsIn(['draft', 'scheduled'])
  @IsOptional()
  status?: 'draft' | 'scheduled';

  @ApiPropertyOptional({ enum: ['feed', 'story'], description: 'Instagram only: story publishes as a 24-hour story' })
  @IsIn(['feed', 'story'])
  @IsOptional()
  placement?: 'feed' | 'story';

  @ApiPropertyOptional({ description: 'Instagram image alt text for blind users (images in the feed only)' })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  altText?: string;
}

export class ResolvePostDto {
  @ApiProperty({ description: 'true: the post is on the account; false: it is not' })
  @ToStrictBoolean()
  @IsBoolean()
  live: boolean;
}

export class CreateCommentRuleDto {
  @ApiProperty({ example: 'Price question' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  name: string;

  @ApiPropertyOptional({ enum: ['all', ...RULE_PLATFORMS], default: 'all' })
  @IsIn(['all', ...RULE_PLATFORMS])
  @IsOptional()
  platform?: 'all' | SocialPlatform;

  @ApiPropertyOptional({ enum: ['comments', 'dms', 'both'], default: 'comments' })
  @IsIn(['comments', 'dms', 'both'])
  @IsOptional()
  appliesTo?: 'comments' | 'dms' | 'both';

  @ApiPropertyOptional({ description: 'Only comments on this Meta post/media ID; empty for all posts' })
  @IsString()
  @MaxLength(100)
  @IsOptional()
  postId?: string;

  @ApiProperty({ enum: ['contains', 'exact', 'regex', 'all'], default: 'contains' })
  @IsIn(['contains', 'exact', 'regex', 'all'])
  matchType: RuleMatchType;

  @ApiProperty({ example: ['price', 'cost', 'how much'] })
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  keywords: string[];

  @ApiProperty({
    example: ['Hi {username}! Sent you the price list in DM ✨'],
    description: 'Reply variations, one is picked at random',
  })
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(1000, { each: true })
  replyTemplates: string[];

  @ApiPropertyOptional({ default: false, description: 'Like the comment (Facebook only; Instagram has no API for it)' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  autoLike?: boolean;

  @ApiPropertyOptional({ default: false })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  autoDm?: boolean;

  @ApiPropertyOptional({ example: 'Hi {username}! Here is our price list: https://example.com/pricing' })
  @IsString()
  @MaxLength(1000)
  @IsOptional()
  autoDmTemplate?: string;

  @ApiPropertyOptional({ default: false, description: 'Write the reply with the configured AI provider' })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  useAi?: boolean;

  @ApiPropertyOptional()
  @IsString()
  @MaxLength(2000)
  @IsOptional()
  aiPrompt?: string;

  @ApiPropertyOptional({ default: 3, description: 'Seconds to wait before replying (0-10)' })
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(10)
  @IsOptional()
  delaySeconds?: number;

  @ApiPropertyOptional({ default: true })
  @ToStrictBoolean()
  @IsBoolean()
  @IsOptional()
  enabled?: boolean;
}

export class UpdateCommentRuleDto extends PartialType(CreateCommentRuleDto) {}

export class ToggleCommentRuleDto {
  @ApiProperty()
  @ToStrictBoolean()
  @IsBoolean()
  enabled: boolean;
}

export class SimulateCommentDto {
  @ApiProperty({ example: 'Hey, what is the price of this?' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2200)
  commentText: string;

  @ApiPropertyOptional({ enum: RULE_PLATFORMS })
  @IsIn(RULE_PLATFORMS)
  @IsOptional()
  platform?: SocialPlatform;

  @ApiPropertyOptional()
  @IsString()
  @MaxLength(100)
  @IsOptional()
  postId?: string;

  @ApiPropertyOptional({ example: 'john_doe' })
  @IsString()
  @MaxLength(150)
  @IsOptional()
  fromUserName?: string;
}

export class SendSocialMediaDto {
  @ApiProperty({ description: 'File content, base64 (max 16 MB file)' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(22_400_000)
  base64: string;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @Matches(/^[\w.+-]+\/[\w.+-]+$/)
  @MaxLength(100)
  mimetype: string;

  @ApiPropertyOptional({ example: 'price-list.pdf' })
  @IsString()
  @IsOptional()
  @MaxLength(200)
  filename?: string;
}

export class SocialBroadcastDto {
  @ApiProperty({ enum: PLATFORMS })
  @IsIn(PLATFORMS)
  platform: SocialPlatform;

  @ApiProperty({ example: 'Diwali offer: 20% off today only!' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  text: string;
}

export class SendSocialMessageDto {
  @ApiProperty({ example: 'Thanks for your message! The price is ₹499.' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  text: string;
}

const LANGUAGES = ['English', 'Hindi', 'Gujarati'] as const;

export class SocialAiCaptionDto {
  @ApiProperty({ enum: ['instagram', 'facebook', 'youtube', 'x', 'linkedin'] })
  @IsIn(['instagram', 'facebook', 'youtube', 'x', 'linkedin'])
  platform: SocialPlatform;

  @ApiProperty({ example: 'Diwali sale on all sarees this week' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  topic: string;

  @ApiPropertyOptional({ enum: LANGUAGES })
  @IsOptional()
  @IsIn(LANGUAGES)
  language?: string;
}

export class SocialAiImageDto {
  @ApiProperty({ example: 'Festive Diwali sale banner, sarees, warm lights, no text' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  prompt: string;

  @ApiPropertyOptional({ enum: ['square', 'portrait', 'story'] })
  @IsOptional()
  @IsIn(['square', 'portrait', 'story'])
  shape?: 'square' | 'portrait' | 'story';

  @ApiPropertyOptional({ enum: IMAGE_PROVIDER_CHOICES, description: 'Leave out for Auto (every provider in order)' })
  @IsOptional()
  @IsIn(IMAGE_PROVIDER_CHOICES)
  provider?: ImageProviderChoice;
}

export class SocialAiVideoDto {
  @ApiProperty({ example: 'Slow pan over a shop full of colourful sarees, diya lights' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1500)
  prompt: string;

  @ApiPropertyOptional({ enum: ['16:9', '9:16', '1:1'] })
  @IsOptional()
  @IsIn(['16:9', '9:16', '1:1'])
  aspectRatio?: '16:9' | '9:16' | '1:1';
}
