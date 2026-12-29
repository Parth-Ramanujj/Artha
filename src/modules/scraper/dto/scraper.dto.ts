import { ApiProperty, ApiPropertyOptional, ApiPropertyOptions } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ToStrictBoolean, ToStrictNumber } from '../../../common/utils/strict-boolean';

export const ENGINE_CHOICES = ['auto', 'http', 'browser', 'reader'] as const;
export const PROXY_CHOICES = ['auto', 'always', 'never'] as const;
export const ACTION_TYPES = ['click', 'type', 'press', 'wait', 'scroll'] as const;

export class FieldDto {
  @ApiProperty({ example: 'price' }) @IsString() @IsNotEmpty() @MaxLength(60) name: string;
  @ApiProperty({ example: '.product .price' }) @IsString() @IsNotEmpty() @MaxLength(300) selector: string;
  @ApiPropertyOptional({ example: 'href', description: "Attribute to read; the element's text when left out" })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  attr?: string;
  @ApiPropertyOptional({ description: 'Every match instead of the first' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  all?: boolean;
  @ApiPropertyOptional({ description: 'The selector is one example: return every element built like it' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  similar?: boolean;
}

export class PageActionDto {
  @ApiProperty({ enum: ACTION_TYPES }) @IsIn(ACTION_TYPES) type: (typeof ACTION_TYPES)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) selector?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) text?: string;
  @ApiPropertyOptional({ example: 'Enter' }) @IsOptional() @IsString() @MaxLength(30) key?: string;
  @ApiPropertyOptional() @IsOptional() @ToStrictNumber() @IsInt() @Min(0) @Max(15_000) ms?: number;
}

export class InstagramQueryDto {
  @ApiPropertyOptional({ example: 'natgeo', description: 'Username, link, or words to search; not used for trending' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  q?: string;
  @ApiPropertyOptional({ description: "The previous page's next_cursor, unchanged" })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  cursor?: string;
}

export class YoutubeQueryDto {
  @ApiProperty({ example: '@YouTube', description: "A channel's @handle or link, a video's link, or words to search" })
  @IsString()
  @MaxLength(500)
  q: string;
  @ApiPropertyOptional({ description: "The previous page's next_cursor, unchanged" })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  cursor?: string;
}

export class TelegramQueryDto {
  @ApiProperty({ example: '@telegram', description: "A channel's or group's @name or t.me link" })
  @IsString()
  @MaxLength(500)
  q: string;
  @ApiPropertyOptional({ description: "Show only the channel's posts with these words" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  words?: string;
  @ApiPropertyOptional({ description: "The previous page's next_before, unchanged" })
  @IsOptional()
  @Matches(/^\d{1,12}$/)
  before?: string;
}

export class XQueryDto {
  @ApiProperty({ description: 'The connected X account that asks, and pays X for what it returns' })
  @IsUUID()
  account: string;
  @ApiProperty({
    example: '@X',
    description:
      "profile: an @name or link. posts, followers, following: the account's id. search: words, or a post's link",
  })
  @IsString()
  @MaxLength(480)
  q: string;
  @ApiPropertyOptional({ minimum: 10, maximum: 1000, description: 'How many to ask for: X charges for each one' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(10)
  @Max(1000)
  count?: number;
  @ApiPropertyOptional({ description: "The previous page's next_cursor, unchanged" })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  cursor?: string;
}

export class MetaQueryDto {
  @ApiProperty({
    example: '@meta',
    description: 'A name or link, words to search, or the id of a Page or post from an earlier answer',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  q: string;
  @ApiPropertyOptional({ description: "The previous page's next_cursor, unchanged" })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  cursor?: string;
}

export class YoutubeSubscribeDto {
  @ApiProperty({ description: 'The YouTube connection to subscribe from' }) @IsUUID() accountId: string;
  @ApiProperty({ example: 'UCBR8-60-B28hp2BmDPdntcQ' }) @Matches(/^UC[\w-]{22}$/) channelId: string;
}

/** How each page is fetched and what is read from it. */
export class PageOptionsDto {
  @ApiPropertyOptional({ default: true, description: 'Drop menus, footers, sidebars, pop-ups and ads' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  onlyMainContent?: boolean;
  @ApiPropertyOptional({ enum: ENGINE_CHOICES, default: 'auto', description: 'auto: HTTP, then browser, then reader' })
  @IsOptional()
  @IsIn(ENGINE_CHOICES)
  engine?: (typeof ENGINE_CHOICES)[number];
  @ApiPropertyOptional({
    enum: PROXY_CHOICES,
    default: 'auto',
    description: 'auto: through the server’s proxy only after the site refused a direct visit',
  })
  @IsOptional()
  @IsIn(PROXY_CHOICES)
  proxy?: (typeof PROXY_CHOICES)[number];
  @ApiPropertyOptional({ description: 'Extra wait in the browser for late content (ms)' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(15_000)
  waitMs?: number;
  @ApiPropertyOptional({ description: 'Scroll to the bottom until nothing new loads (uses the browser)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  scroll?: boolean;
  @ApiPropertyOptional({ type: [PageActionDto], description: 'Clicks and typing before the page is read' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PageActionDto)
  actions?: PageActionDto[];
  @ApiPropertyOptional({ type: [String], description: 'Keep only these parts (CSS selectors)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  includeTags?: string[];
  @ApiPropertyOptional({ type: [String], description: 'Also remove these parts (CSS selectors)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  excludeTags?: string[];
  @ApiPropertyOptional({ description: 'Also return the cleaned HTML' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  includeHtml?: boolean;
  @ApiPropertyOptional({ type: [FieldDto], description: 'Values to pick with CSS selectors (adaptive)' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => FieldDto)
  fields?: FieldDto[];
  @ApiPropertyOptional({ example: 'The product name, price and whether it is in stock', description: 'AI extraction' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  extractPrompt?: string;
  @ApiPropertyOptional({ description: 'A picture of the whole page (uses the browser)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  screenshot?: boolean;
  @ApiPropertyOptional({ description: 'Compare with the last read of this page: new, same or changed, with the lines' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  trackChanges?: boolean;
  @ApiPropertyOptional({ description: 'Reuse a copy read with the same options at most this many minutes ago' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(10_080)
  maxAgeMinutes?: number;
  @ApiPropertyOptional({ description: 'JSON schema or an example of the JSON wanted from the AI extraction' })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  extractSchema?: string;
}

export class ScrapeDto extends PageOptionsDto {
  @ApiProperty({ example: 'https://example.com/pricing' }) @IsString() @IsNotEmpty() @MaxLength(2000) url: string;
}

class JobDto {
  @ApiPropertyOptional({ description: 'An address that gets a POST {event: "scrape.finished", job} when the job ends' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  webhookUrl?: string;
}

class WithPageOptions extends JobDto {
  @ApiPropertyOptional({ type: PageOptionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => PageOptionsDto)
  options?: PageOptionsDto;
}

const PATHS: ApiPropertyOptions = {
  type: [String],
  example: ['/blog/*'],
  description: 'Path patterns, "*" = anything',
};

export class CrawlDto extends WithPageOptions {
  @ApiProperty({ example: 'https://example.com' }) @IsString() @IsNotEmpty() @MaxLength(2000) url: string;
  @ApiPropertyOptional({ default: 50 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(1000) limit?: number;
  @ApiPropertyOptional({ default: 3, description: 'Link hops from the start page' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(10)
  maxDepth?: number;
  @ApiPropertyOptional(PATHS)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  includePaths?: string[];
  @ApiPropertyOptional(PATHS)
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  excludePaths?: string[];
  @ApiPropertyOptional({ description: 'Leave the start URL’s folder and crawl the whole site' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  entireSite?: boolean;
  @ApiPropertyOptional() @IsOptional() @ToStrictBoolean() @IsBoolean() allowSubdomains?: boolean;
  @ApiPropertyOptional({ default: true, description: 'Start from the sitemap as well as from links' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  useSitemap?: boolean;
  @ApiPropertyOptional({ description: 'Read pages robots.txt asks crawlers to skip (your own site)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  ignoreRobots?: boolean;
  @ApiPropertyOptional({ default: 300, description: 'Pause between pages of the site (ms)' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(10_000)
  delayMs?: number;
}

export const AUTO_WANTS = ['auto', 'list', 'site'] as const;

export class AutoScrapeDto {
  @ApiProperty({
    example: 'https://example.com/members',
    description: 'Any page: a list, a table, a profile or a home page',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  url: string;
  @ApiPropertyOptional({
    enum: AUTO_WANTS,
    default: 'auto',
    description: 'What to take: decided by the page (auto), the list on it, or the contact details of the site',
  })
  @IsOptional()
  @IsIn(AUTO_WANTS)
  want?: (typeof AUTO_WANTS)[number];
  @ApiPropertyOptional({ default: 100, description: 'The most pages of a list to read' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(500)
  maxPages?: number;
  @ApiPropertyOptional({ description: 'Read pages robots.txt asks crawlers to skip (your own site)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  ignoreRobots?: boolean;
}

export class TableScrapeDto extends WithPageOptions {
  @ApiProperty({ example: 'https://example.com/directory' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  url: string;
  @ApiPropertyOptional({
    description: 'CSS selector of the table, or of an element inside it; the biggest data table by default',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  tableSelector?: string;
  @ApiPropertyOptional({
    example: 'https://example.com/list?page={page}',
    description: 'A URL containing {page}; each page number is fetched in turn (highest priority)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  @Matches(/\{page\}/, { message: 'pageUrlPattern must contain {page}' })
  pageUrlPattern?: string;
  @ApiPropertyOptional({ default: 1, description: 'The first page number put into {page}' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(100_000)
  pageStart?: number;
  @ApiPropertyOptional({ default: 100, description: 'The most pages to read' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(500)
  maxPages?: number;
  @ApiPropertyOptional({
    description: 'CSS selector of the Next button, when the one that says so is not the right one (uses the browser)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  nextSelector?: string;
  @ApiPropertyOptional({ description: 'Scroll to load more rows into one page instead of paging (uses the browser)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  infiniteScroll?: boolean;
  @ApiPropertyOptional({ description: 'Read pages robots.txt asks crawlers to skip (your own site)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  ignoreRobots?: boolean;
  @ApiPropertyOptional({ default: 300, description: 'Pause between pages (ms)' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  @Max(10_000)
  delayMs?: number;
}

export class BatchDto extends WithPageOptions {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsString({ each: true })
  @MaxLength(2000, { each: true })
  urls: string[];
}

export class SearchScrapeDto extends WithPageOptions {
  @ApiProperty({ example: 'best crm for real estate agents' }) @IsString() @IsNotEmpty() @MaxLength(300) query: string;
  @ApiPropertyOptional({ default: 5, description: 'How many results to read' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number;
}

export class MapDto {
  @ApiProperty({ example: 'https://example.com' }) @IsString() @IsNotEmpty() @MaxLength(2000) url: string;
  @ApiPropertyOptional({ description: 'Only URLs containing these words' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
  @ApiPropertyOptional({ default: 1000 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(5000) limit?: number;
  @ApiPropertyOptional() @IsOptional() @ToStrictBoolean() @IsBoolean() allowSubdomains?: boolean;
}

export class ResearchDto extends JobDto {
  @ApiProperty({ example: 'Which CRMs do Indian real estate brokers use, and what do they cost?' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  question: string;
  @ApiPropertyOptional({ default: 8, description: 'Pages to read at most' })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(3)
  @Max(15)
  maxPages?: number;
}

export class AgentDto extends JobDto {
  @ApiProperty({ example: 'https://example.com' }) @IsString() @IsNotEmpty() @MaxLength(2000) url: string;
  @ApiProperty({ example: 'Open the pricing page and list every plan with its monthly price' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  goal: string;
  @ApiPropertyOptional({ default: 12 }) @IsOptional() @ToStrictNumber() @IsInt() @Min(1) @Max(25) maxSteps?: number;
  @ApiPropertyOptional({ description: 'Also show the AI a screenshot each step (pictures, charts, maps, canvases)' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  vision?: boolean;
  @ApiPropertyOptional({ description: 'Let it open and type on sites other than the start site and those in the goal' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  allowOtherSites?: boolean;
  @ApiPropertyOptional({
    description: 'Let it press pay, order, delete and send buttons even if the goal names no such step',
  })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  allowActions?: boolean;
  @ApiPropertyOptional({ description: 'Browse through the server’s proxy' })
  @IsOptional()
  @ToStrictBoolean()
  @IsBoolean()
  proxy?: boolean;
}

export class BuildProfilesDto {
  @ApiProperty({
    type: [String],
    example: ['https://example.in https://www.instagram.com/example'],
    description: 'One profile per line: the links of one business or person, separated by spaces',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(4000, { each: true })
  lines: string[];
}

export class ProfilesQueryDto {
  @ApiPropertyOptional({ description: 'A name, phone, email or word to search the saved profiles by' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(0)
  offset?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 50, default: 25 })
  @IsOptional()
  @ToStrictNumber()
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
