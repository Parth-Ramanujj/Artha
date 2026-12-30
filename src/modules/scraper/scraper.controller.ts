import { createReadStream } from 'fs';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { CurrentApiKey, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { BusinessService } from '../business/business.service';
import { returnOriginFor } from '../integrations/google/google.controller';
import {
  AgentDto,
  BatchDto,
  CrawlDto,
  InstagramQueryDto,
  MapDto,
  MetaQueryDto,
  ResearchDto,
  ScrapeDto,
  SearchScrapeDto,
  TableScrapeDto,
  AutoScrapeDto,
  BuildProfilesDto,
  ProfilesQueryDto,
  TelegramQueryDto,
  XQueryDto,
  YoutubeQueryDto,
  YoutubeSubscribeDto,
} from './dto/scraper.dto';
import { FACEBOOK_KINDS, ScraperFacebookService } from './scraper-facebook.service';
import { INSTAGRAM_KINDS, ScraperInstagramService } from './scraper-instagram.service';
import { ScraperProfileService } from './scraper-profile.service';
import { jobView } from './scraper-secrets';
import { ScraperTelegramService } from './scraper-telegram.service';
import { ScraperThreadsService, THREADS_KINDS } from './scraper-threads.service';
import { ScraperXService, X_KINDS } from './scraper-x.service';
import { ScraperYoutubeService, YOUTUBE_KINDS } from './scraper-youtube.service';
import { ScraperService } from './scraper.service';
import { setThreadsCookie, threadsRedirectUri } from './threads-login.controller';

const EXPORTS = {
  json: { type: 'application/json', ext: 'json' },
  csv: { type: 'text/csv; charset=utf-8', ext: 'csv' },
  md: { type: 'text/markdown; charset=utf-8', ext: 'md' },
} as const;

/** Aborts when the caller goes away before the answer, so nobody's read keeps a tab. */
function closed(res: Response): AbortSignal {
  const abort = new AbortController();
  res.once('close', () => res.writableFinished || abort.abort());
  return abort.signal;
}

/**
 * X forbids asking other people for the keys of their X app, so a customer's key never reads X: only the super admin,
 * with the owner's own X account.
 */
export function assertMayUseX(key?: ApiKey): void {
  if (key?.businessId) throw new ForbiddenException('X is only for the super admin.');
}

/** Facebook and Threads wait for Meta's approval (App Review); until then only the super admin has them. */
export function assertMayUseMeta(key?: ApiKey): void {
  if (key?.businessId) throw new ForbiddenException('Facebook and Threads are only for the super admin for now.');
}

/** Profiles hold other people's contact details and are the owner's own tool: only the super admin. */
export function assertMayUseProfiles(key?: ApiKey): void {
  if (key?.businessId) throw new ForbiddenException('Profiles are only for the super admin.');
}

/** Web scraping: business-wide (not tied to one WhatsApp number), so session-restricted keys are fenced out. */
@ApiTags('scraper')
@Controller('scraper')
@RequireActiveBusiness()
@RequireUnscopedKey()
export class ScraperController {
  constructor(
    private readonly scraper: ScraperService,
    private readonly businessService: BusinessService,
    private readonly instagramService: ScraperInstagramService,
    private readonly youtubeService: ScraperYoutubeService,
    private readonly telegramService: ScraperTelegramService,
    private readonly xService: ScraperXService,
    private readonly facebookService: ScraperFacebookService,
    private readonly threadsService: ScraperThreadsService,
    private readonly profileService: ScraperProfileService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Post('scrape')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary: 'Read one page: clean markdown, links, contacts, structured data, picked fields, AI extract',
  })
  async scrape(@CurrentApiKey() apiKey: ApiKey, @Body() dto: ScrapeDto, @Res({ passthrough: true }) res: Response) {
    const signal = closed(res);
    return this.scraper.scrape(await this.businessId(apiKey), dto, signal);
  }

  @Post('map')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "List a site's page addresses from its sitemaps and start page, without reading them" })
  async map(@CurrentApiKey() apiKey: ApiKey, @Body() dto: MapDto, @Res({ passthrough: true }) res: Response) {
    const signal = closed(res);
    return this.scraper.map(await this.businessId(apiKey), dto, signal);
  }

  @Post('crawl')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Start reading a whole site in the background; poll the job for progress' })
  async crawl(@CurrentApiKey() apiKey: ApiKey, @Body() dto: CrawlDto) {
    return jobView(await this.scraper.startCrawl(await this.businessId(apiKey), dto));
  }

  @Post('batch')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Start reading a list of URLs in the background' })
  async batch(@CurrentApiKey() apiKey: ApiKey, @Body() dto: BatchDto) {
    return jobView(await this.scraper.startBatch(await this.businessId(apiKey), dto));
  }

  @Post('auto')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary: 'From one link, list names, phones, emails and other details; poll the job, then export as CSV',
  })
  async auto(@CurrentApiKey() apiKey: ApiKey, @Body() dto: AutoScrapeDto) {
    return jobView(await this.scraper.startAuto(await this.businessId(apiKey), dto));
  }

  @Post('table')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Read a page’s table and walk its pagination; poll the job, then export as CSV' })
  async table(@CurrentApiKey() apiKey: ApiKey, @Body() dto: TableScrapeDto) {
    return jobView(await this.scraper.startTable(await this.businessId(apiKey), dto));
  }

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Search the web (no key) and read the top results in the background' })
  async search(@CurrentApiKey() apiKey: ApiKey, @Body() dto: SearchScrapeDto) {
    return jobView(await this.scraper.startSearch(await this.businessId(apiKey), dto));
  }

  @Post('agent')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary: 'Start an AI that browses (clicks, types, scrolls) to complete a task and report the result',
  })
  async agent(@CurrentApiKey() apiKey: ApiKey, @Body() dto: AgentDto) {
    return jobView(await this.scraper.startAgent(await this.businessId(apiKey), dto));
  }

  @Post('research')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Research a question: search, read the best pages, write a report with sources' })
  async research(@CurrentApiKey() apiKey: ApiKey, @Body() dto: ResearchDto) {
    return jobView(await this.scraper.startResearch(await this.businessId(apiKey), dto));
  }

  @Get('capabilities')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'What this server offers: whether a proxy is set up' })
  capabilities() {
    return this.scraper.capabilities();
  }

  @Get('instagram/:kind')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Public Instagram data without a login: a profile, posts, reels, comments, a search' })
  @ApiParam({ name: 'kind', enum: INSTAGRAM_KINDS })
  instagram(@Param('kind') kind: string, @Query() query: InstagramQueryDto) {
    return this.instagramService.get(kind, query.q, query.cursor);
  }

  @Get('youtube/accounts')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'The YouTube connections that can subscribe to a channel' })
  async youtubeAccounts(@CurrentApiKey() apiKey: ApiKey) {
    return this.youtubeService.accounts(await this.businessId(apiKey));
  }

  @Post('youtube/subscribe')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Subscribe to a channel from a connected YouTube account (50 quota units)' })
  async youtubeSubscribe(@CurrentApiKey() apiKey: ApiKey, @Body() dto: YoutubeSubscribeDto) {
    return this.youtubeService.subscribe(await this.businessId(apiKey), dto.accountId, dto.channelId);
  }

  @Get('youtube/:kind')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "Public YouTube data from Google's API: a channel, its videos, comments, a channel search" })
  @ApiParam({ name: 'kind', enum: YOUTUBE_KINDS })
  youtube(@Param('kind') kind: string, @Query() query: YoutubeQueryDto) {
    return this.youtubeService.get(kind, query.q, query.cursor);
  }

  @Get('telegram')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "A public Telegram channel or group: its size and description, and a channel's posts" })
  telegram(@Query() query: TelegramQueryDto) {
    return this.telegramService.get(query.q, query.words, query.before);
  }

  @Get('x/accounts')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'The connected X accounts that can read X (super admin only)' })
  async xAccounts(@CurrentApiKey() apiKey: ApiKey) {
    assertMayUseX(apiKey);
    return this.xService.accounts(await this.businessId(apiKey));
  }

  @Get('x/:kind')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({
    summary: 'X (Twitter), paid by the connected X account: a profile, posts, followers, a search (super admin only)',
  })
  @ApiParam({ name: 'kind', enum: X_KINDS })
  async x(@CurrentApiKey() apiKey: ApiKey, @Param('kind') kind: string, @Query() query: XQueryDto) {
    assertMayUseX(apiKey);
    return this.xService.get(await this.businessId(apiKey), kind, query);
  }

  @Get('facebook/:kind')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({
    summary:
      "Public Facebook Pages from Meta's API: a Page, its posts, their comments, a search; ads running in India, from SerpApi (super admin only)",
  })
  @ApiParam({ name: 'kind', enum: FACEBOOK_KINDS })
  facebook(@CurrentApiKey() apiKey: ApiKey, @Param('kind') kind: string, @Query() query: MetaQueryDto) {
    assertMayUseMeta(apiKey);
    return this.facebookService.get(kind, query.q, query.cursor);
  }

  @Get('threads/account')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'The connected Threads login, or null (super admin only)' })
  async threadsAccount(@CurrentApiKey() apiKey: ApiKey) {
    assertMayUseMeta(apiKey);
    return { account: await this.threadsService.account(await this.businessId(apiKey)) };
  }

  @Delete('threads/account')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Delete the Threads login (super admin only)' })
  async threadsDisconnect(@CurrentApiKey() apiKey: ApiKey) {
    assertMayUseMeta(apiKey);
    await this.threadsService.disconnect(await this.businessId(apiKey));
    return { success: true };
  }

  @Post('threads/connect')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: "The address of Threads' own sign-in page (super admin only)" })
  async threadsConnect(
    @CurrentApiKey() apiKey: ApiKey,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    assertMayUseMeta(apiKey);
    const { url, state } = this.threadsService.connectUrl(
      await this.businessId(apiKey),
      threadsRedirectUri(req),
      returnOriginFor(req),
    );
    setThreadsCookie(req, res, state);
    return { url };
  }

  @Get('threads/:kind')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({
    summary: "Public Threads data from Meta's API: a profile, its posts, a word search (super admin only)",
  })
  @ApiParam({ name: 'kind', enum: THREADS_KINDS })
  async threads(@CurrentApiKey() apiKey: ApiKey, @Param('kind') kind: string, @Query() query: MetaQueryDto) {
    assertMayUseMeta(apiKey);
    return this.threadsService.get(await this.businessId(apiKey), kind, query.q, query.cursor);
  }

  @Post('profiles/build')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({
    summary:
      'Build one saved profile per line of links: websites and link pages are read, social accounts are kept as links (super admin only)',
  })
  async buildProfiles(@CurrentApiKey() apiKey: ApiKey, @Body() dto: BuildProfilesDto) {
    assertMayUseProfiles(apiKey);
    return jobView(await this.profileService.build(await this.businessId(apiKey), dto));
  }

  @Get('profiles')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'The saved profiles, last changed first, with a search (super admin only)' })
  async profiles(@CurrentApiKey() apiKey: ApiKey, @Query() query: ProfilesQueryDto) {
    assertMayUseProfiles(apiKey);
    return this.profileService.list(await this.businessId(apiKey), query.q, query.offset, query.limit);
  }

  @Get('profiles/export')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Download the saved profiles as one CSV file (super admin only)' })
  async exportProfiles(@CurrentApiKey() apiKey: ApiKey, @Query() query: ProfilesQueryDto, @Res() res: Response) {
    assertMayUseProfiles(apiKey);
    const chunks = this.profileService.export(await this.businessId(apiKey), query.q);
    // The first piece is read before any header goes out, so a failure is still a normal error.
    let next = await chunks.next();
    res.set({ 'Content-Type': EXPORTS.csv.type, 'Content-Disposition': 'attachment; filename="profiles.csv"' });
    // The byte-order mark is what makes Excel read a CSV as UTF-8.
    res.write('\uFEFF');
    for (; !next.done; next = await chunks.next()) res.write(next.value);
    res.end();
  }

  @Delete('profiles/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Delete a saved profile (super admin only)' })
  async removeProfile(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    assertMayUseProfiles(apiKey);
    await this.profileService.remove(await this.businessId(apiKey), id);
  }

  @Post('profiles/:id/brief')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({
    summary:
      "Ask the AI what a saved profile's business sells and who buys from it, from its own web pages (super admin only)",
  })
  async briefProfile(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    assertMayUseProfiles(apiKey);
    return this.profileService.brief(await this.businessId(apiKey), id, closed(res));
  }

  @Get('jobs')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Recent scrapes, newest first' })
  async jobs(@CurrentApiKey() apiKey: ApiKey) {
    return (await this.scraper.listJobs(await this.businessId(apiKey))).map(jobView);
  }

  @Get('jobs/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'One scrape with its live progress and result' })
  async job(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return jobView(await this.scraper.getJob(await this.businessId(apiKey), id));
  }

  @Get('jobs/:id/pages')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'The pages a scrape read (without their text), 50 at a time' })
  async pages(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ) {
    return this.scraper.listPages(await this.businessId(apiKey), id, Number(offset) || 0, Number(limit) || 50);
  }

  @Get('jobs/:id/export')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Download every page of a scrape as JSON, CSV or one markdown file' })
  async export(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('format') format: string = 'json',
    @Res() res: Response,
  ) {
    if (!(format in EXPORTS)) throw new BadRequestException('format must be json, csv or md');
    const kind = EXPORTS[format as keyof typeof EXPORTS];
    const chunks = this.scraper.export(await this.businessId(apiKey), id, format as keyof typeof EXPORTS);
    // The first piece is read before any header goes out, so "not found" is still a normal error.
    let next = await chunks.next();
    res.set({ 'Content-Type': kind.type, 'Content-Disposition': `attachment; filename="scrape-${id}.${kind.ext}"` });
    // The byte-order mark is what makes Excel read a CSV as UTF-8.
    if (format === 'csv') res.write('﻿');
    for (; !next.done; next = await chunks.next()) res.write(next.value);
    res.end();
  }

  @Post('jobs/:id/stop')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Stop a running scrape; the pages it already read are kept' })
  async stop(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return jobView(await this.scraper.stop(await this.businessId(apiKey), id));
  }

  @Post('jobs/:id/resume')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Go on with a stopped, failed or interrupted site or list read where it left off' })
  async resume(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return jobView(await this.scraper.resume(await this.businessId(apiKey), id));
  }

  @Delete('jobs/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Delete a scrape and its pages' })
  async remove(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    await this.scraper.remove(await this.businessId(apiKey), id);
  }

  @Get('pages/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'One page in full: markdown, links, contacts, structured data, fields, AI extract' })
  async page(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.scraper.getPage(await this.businessId(apiKey), id);
  }

  @Get('pages/:id/screenshot')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'The picture of a page read with the screenshot option (JPEG)' })
  async screenshot(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    const file = await this.scraper.screenshotFile(await this.businessId(apiKey), id);
    return new StreamableFile(createReadStream(file), { type: 'image/jpeg' });
  }
}
