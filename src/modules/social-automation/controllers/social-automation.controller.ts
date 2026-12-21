import { AiDailyLimit } from '../../../common/utils/ai-daily-limit';
import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { dashboardBaseFor, returnOriginFor, serverOriginFor } from '../../integrations/google/google.controller';
import { isCustomerKey } from '../../auth/features';
import { NO_DASHBOARD } from '../../../common/utils/connect-result-page';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CurrentApiKey,
  RequireRole,
  RequireUnscopedKey,
  OwnBusinessAdmin,
} from '../../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../../auth/guards/business-scope.guard';
import { BusinessService } from '../../business/business.service';
import {
  CreateCommentRuleDto,
  CreateSocialAccountDto,
  CreateSocialPostDto,
  SendSocialMediaDto,
  SetSocialPausedDto,
  GenerateSocialReportDto,
  SocialCaptionPackDto,
  SocialHashtagDto,
  SocialTrendIdeasDto,
  SocialContentPlanDto,
  SocialContentProfileDto,
  SocialCreativeDto,
  SocialPostDecisionDto,
  SocialAgentSettingsDto,
  SocialCommentSendDto,
  SocialReportSettingsDto,
  SocialBroadcastDto,
  SendSocialMessageDto,
  SocialAiCaptionDto,
  SocialAiImageDto,
  SocialAiVideoDto,
  SimulateCommentDto,
  ToggleCommentRuleDto,
  UpdateCommentRuleDto,
  UpdateSocialAccountDto,
  UpdateSocialPostDto,
  ResolvePostDto,
} from '../dto/social-automation.dto';
import { SocialAutomationService } from '../social-automation.service';
import { SocialInboxService } from '../social-inbox.service';
import { agentPaused } from '../social-safety.service';
import { SocialAnalyticsService } from '../social-analytics.service';
import { SocialReportsService } from '../social-reports.service';
import { SocialContentService } from '../social-content.service';
import { SocialApprovalService } from '../social-approval.service';
import { SocialCommentAgentService } from '../social-comment-agent.service';
import { SocialDmAgentService } from '../social-dm-agent.service';
import { SocialGrowthService } from '../social-growth.service';
import { SocialAiMediaService } from '../social-ai-media.service';
import { SocialYoutubeService } from '../services/social-youtube.service';
import type { SocialPlatform } from '../entities/social-automation.entity';

@ApiTags('social-automation')
@Controller('social-automation')
@RequireActiveBusiness()
@RequireUnscopedKey()
export class SocialAutomationController {
  constructor(
    private readonly socialService: SocialAutomationService,
    private readonly businessService: BusinessService,
    private readonly inbox: SocialInboxService,
    private readonly aiMedia: SocialAiMediaService,
    private readonly youtube: SocialYoutubeService,
    private readonly analytics: SocialAnalyticsService,
    private readonly reports: SocialReportsService,
    private readonly content: SocialContentService,
    private readonly approval: SocialApprovalService,
    private readonly commentAgent: SocialCommentAgentService,
    private readonly dmAgent: SocialDmAgentService,
    private readonly growth: SocialGrowthService,
  ) {}

  /** An agent key has no Artha dashboard to come back to: its sign-in ends on a "done" page. */
  private returnTo(apiKey: ApiKey | undefined, dashboard: string): string {
    return apiKey && isCustomerKey(apiKey) ? NO_DASHBOARD : dashboard;
  }

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  // --- OVERVIEW ---
  @Get('overview')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Social automation statistics and overview' })
  async getOverview(@CurrentApiKey() apiKey: ApiKey) {
    return this.socialService.getOverview(await this.businessId(apiKey));
  }

  // --- ACCOUNTS ---
  @Get('accounts')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'List connected Instagram & Facebook accounts' })
  async listAccounts(@CurrentApiKey() apiKey: ApiKey) {
    return this.socialService.listAccounts(await this.businessId(apiKey));
  }

  @Post('accounts')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Connect Instagram / Facebook account' })
  async createAccount(@CurrentApiKey() apiKey: ApiKey, @Body() dto: CreateSocialAccountDto) {
    return this.socialService.createAccount(await this.businessId(apiKey), dto);
  }

  @Put('accounts/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Update connected account credentials' })
  async updateAccount(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSocialAccountDto,
  ) {
    return this.socialService.updateAccount(await this.businessId(apiKey), id, dto);
  }

  @Get('analytics/:accountId')
  @ApiOperation({ summary: 'Instagram analytics: followers per day, day insights, and insights per post' })
  async analyticsReport(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Query('days') days?: string,
  ) {
    const n = Math.min(365, Math.max(1, Number(days) || 90));
    return this.analytics.report(await this.businessId(apiKey), accountId, n);
  }

  @Post('analytics/:accountId/refresh')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Fetch Instagram analytics now instead of waiting for the daily run' })
  async analyticsRefresh(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.analytics.refresh(await this.businessId(apiKey), accountId);
  }

  @Get('content/:accountId/profile')
  @ApiOperation({ summary: 'Brand profile the AI content tools write from' })
  async contentProfile(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.content.getProfile(await this.businessId(apiKey), accountId);
  }

  @Put('content/:accountId/profile')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({
    summary: 'Save the brand profile: business info, goals, audience, voice, language, festivals, colour',
  })
  async saveContentProfile(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialContentProfileDto,
  ) {
    return this.content.saveProfile(await this.businessId(apiKey), accountId, dto);
  }

  @Get('content/:accountId/plan/:month')
  @ApiOperation({ summary: 'The saved content calendar of a month (YYYY-MM) and its festival days' })
  async contentPlan(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('month') month: string,
  ) {
    return this.content.getPlan(await this.businessId(apiKey), accountId, month);
  }

  @AiDailyLimit('text')
  @Post('content/:accountId/plan')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'AI content calendar for a month, from the brand profile, festivals and what has worked' })
  async makeContentPlan(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialContentPlanDto,
  ) {
    return this.content.plan(await this.businessId(apiKey), accountId, dto.month, dto.postsPerWeek);
  }

  @AiDailyLimit('text')
  @Post('content/:accountId/trends')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "Post ideas from the account's own best posts and the agency's trend notes (no scraping)" })
  async trendIdeas(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialTrendIdeasDto,
  ) {
    return this.content.trendIdeas(await this.businessId(apiKey), accountId, dto.notes);
  }

  @Get('growth/:accountId/competitors')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Benchmark competitors through the official Business Discovery API (public counts only)' })
  async competitors(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.growth.competitors(await this.businessId(apiKey), accountId);
  }

  @Get('growth/:accountId/instagram/:username/posts')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary: 'Profile and public posts of an Instagram Business/Creator account (official Business Discovery API)',
  })
  async instagramPosts(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('username') username: string,
    @Query('max') max?: string,
  ) {
    return this.growth.instagramPosts(await this.businessId(apiKey), accountId, username, Number(max) || undefined);
  }

  @Get('growth/:accountId/instagram/:username/export')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'The same posts as a ZIP: JSON, CSV and the photos and videos' })
  async instagramPostsExport(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('username') username: string,
    @Query('max') max: string | undefined,
    @Res() res: Response,
  ) {
    // Looked up before any header goes out, so a failure is still a normal JSON error.
    const found = await this.growth.instagramPosts(
      await this.businessId(apiKey),
      accountId,
      username,
      Number(max) || undefined,
    );
    res
      .type('application/zip')
      .setHeader('Content-Disposition', `attachment; filename="${found.username}_instagram_posts.zip"`);
    await this.growth.writePostsZip(found, res);
  }

  @Get('growth/:accountId/hashtags')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "Hashtags searched in the last 7 days, out of Meta's 30" })
  async hashtagUsage(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.growth.hashtagUsage(await this.businessId(apiKey), accountId);
  }

  @Post('growth/:accountId/hashtags')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Top posts and related hashtags for one hashtag (official Hashtag Search API)' })
  async searchHashtag(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialHashtagDto,
  ) {
    return this.growth.hashtag(await this.businessId(apiKey), accountId, dto.hashtag);
  }

  @AiDailyLimit('text')
  @Post('content/:accountId/caption')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Caption, CTA, hashtags, alt text and (for reels) a script, in the chosen language' })
  async captionPack(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialCaptionPackDto,
  ) {
    return this.content.captionPack(await this.businessId(apiKey), accountId, dto);
  }

  @AiDailyLimit('image')
  @Post('content/:accountId/creative')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary: "Brand creative from the client's own photo: headline, logo and brand colour; returns a public URL",
  })
  async creative(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialCreativeDto,
    @Req() req: Request,
  ) {
    return this.content.creative(await this.businessId(apiKey), accountId, dto, serverOriginFor(req));
  }

  @Get('reports/:accountId')
  @ApiOperation({ summary: 'Weekly/monthly Instagram reports of an account, newest first' })
  async listReports(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.reports.list(await this.businessId(apiKey), accountId);
  }

  @Get('reports/:accountId/settings')
  @ApiOperation({ summary: 'Report schedule, language and recipients' })
  async reportSettings(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.reports.getSettings(await this.businessId(apiKey), accountId);
  }

  @Put('reports/:accountId/settings')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Save report schedule, language and recipients' })
  async saveReportSettings(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialReportSettingsDto,
  ) {
    return this.reports.saveSettings(await this.businessId(apiKey), accountId, dto);
  }

  @AiDailyLimit('text')
  @Post('reports/:accountId')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Make and send the report of the last complete week or month now' })
  async generateReport(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: GenerateSocialReportDto,
  ) {
    const report = await this.reports.generateNow(await this.businessId(apiKey), accountId, dto.period);
    return { ...report, html: undefined, data: undefined };
  }

  @Get('report/:id/html')
  @ApiOperation({ summary: 'The report as an HTML page' })
  async reportHtml(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const report = await this.reports.get(await this.businessId(apiKey), id);
    // The page is ours but served from the API origin: no scripts may run in it.
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.type('html').send(report.html);
  }

  @Get('report/:id/pdf')
  @ApiOperation({ summary: 'The report as a PDF' })
  async reportPdf(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const report = await this.reports.get(await this.businessId(apiKey), id);
    const pdf = await this.reports.pdf(report.html);
    res
      .type('application/pdf')
      .setHeader('Content-Disposition', `attachment; filename="instagram-${report.period}-${report.start}.pdf"`)
      .send(pdf);
  }

  @Get('safety')
  @ApiOperation({ summary: 'Kill switch state: server-wide AGENT_PAUSED and per-account pause / dry-run / caps' })
  async safetyStatus(@CurrentApiKey() apiKey: ApiKey) {
    const accounts = await this.socialService.listAccounts(await this.businessId(apiKey));
    return {
      serverPaused: agentPaused(),
      accounts: accounts.map(a => ({
        id: a.id,
        accountName: a.accountName,
        platform: a.platform,
        paused: a.paused,
        dryRun: a.dryRun,
        dailyReplyCap: a.dailyReplyCap,
        dailyDmCap: a.dailyDmCap,
      })),
    };
  }

  @Post('safety/pause')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Pause or resume every account of the business (reads continue)' })
  async setPaused(@CurrentApiKey() apiKey: ApiKey, @Body() dto: SetSocialPausedDto) {
    return this.socialService.setPaused(await this.businessId(apiKey), dto.paused);
  }

  @Delete('accounts/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Disconnect / delete account' })
  async deleteAccount(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    await this.socialService.deleteAccount(await this.businessId(apiKey), id);
    return { success: true };
  }

  @Get('linkedin/connect')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'LinkedIn sign-in link to connect a member profile for posting' })
  async linkedinConnect(@CurrentApiKey() apiKey: ApiKey, @Req() req: Request) {
    return this.socialService.linkedinConnectUrl(
      await this.businessId(apiKey),
      serverOriginFor(req),
      this.returnTo(apiKey, dashboardBaseFor(req)),
    );
  }

  @Get('instagram/connect')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Instagram sign-in link: one-click connect for a Business / Creator account' })
  async instagramConnect(@CurrentApiKey() apiKey: ApiKey, @Req() req: Request) {
    return this.socialService.instagramConnectUrl(
      await this.businessId(apiKey),
      serverOriginFor(req),
      this.returnTo(apiKey, dashboardBaseFor(req)),
    );
  }

  @Get('youtube/connect')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({
    summary: 'Google sign-in link that adds a YouTube connection; then POST accounts with platform "youtube"',
  })
  async youtubeConnect(@CurrentApiKey() apiKey: ApiKey, @Req() req: Request) {
    return this.youtube.connectUrl(
      await this.businessId(apiKey),
      this.returnTo(apiKey, returnOriginFor(req)),
      serverOriginFor(req),
    );
  }

  @Post('accounts/:id/test')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Verify account token and connection' })
  async testAccount(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.socialService.testAccountConnection(await this.businessId(apiKey), id);
  }

  // --- AI POST STUDIO (caption, image, video) ---
  @AiDailyLimit('text')
  @Post('ai/caption')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'AI caption for a social post, shaped for the platform' })
  aiCaption(@Body() dto: SocialAiCaptionDto) {
    return this.aiMedia.caption(dto.platform, dto.topic, dto.language);
  }

  @AiDailyLimit('image')
  @Post('ai/image')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'AI image from a prompt; returns a public HTTPS URL usable as the post media' })
  aiImage(@Body() dto: SocialAiImageDto, @Req() req: Request) {
    return this.aiMedia.image(dto.prompt, dto.shape, serverOriginFor(req), dto.provider);
  }

  @Get('ai/image/providers')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Image providers and whether each one has its key on this server' })
  aiImageProviders() {
    return this.aiMedia.imageProviderStatus();
  }

  @AiDailyLimit('video')
  @Post('ai/video')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary: 'Start an AI video job (fal.ai with FAL_KEY, else a free animated AI image); poll ai/video/:id',
  })
  aiVideo(@Body() dto: SocialAiVideoDto, @Req() req: Request) {
    return this.aiMedia.startVideo(dto.prompt, dto.aspectRatio, serverOriginFor(req));
  }

  @Get('ai/video/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'AI video job status; url is set when done' })
  aiVideoStatus(@Param('id') id: string) {
    return this.aiMedia.videoStatus(id);
  }

  // --- POSTS ---
  @Get('posts')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'List automated & scheduled posts' })
  async listPosts(@CurrentApiKey() apiKey: ApiKey) {
    return this.socialService.listPosts(await this.businessId(apiKey));
  }

  @Post('posts')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Create or schedule a social media post' })
  async createPost(@CurrentApiKey() apiKey: ApiKey, @Body() dto: CreateSocialPostDto) {
    const creator = apiKey?.name || 'user';
    return this.socialService.createPost(await this.businessId(apiKey), dto, creator);
  }

  @Get('dm-agent/waiting')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'DM chats the bot handed to a person, or where the customer said stop' })
  async dmWaiting(@CurrentApiKey() apiKey: ApiKey) {
    return this.dmAgent.waiting(await this.businessId(apiKey));
  }

  @Post('dm-agent/threads/:id/resume')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Give a handed-off DM chat back to the bot' })
  async dmResume(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.dmAgent.resume(await this.businessId(apiKey), id);
  }

  @Get('comment-agent/queue')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Comment replies waiting for approval, and comments a person must answer' })
  async commentQueue(@CurrentApiKey() apiKey: ApiKey) {
    return this.commentAgent.queue(await this.businessId(apiKey));
  }

  @Post('comment-agent/comments/:id/send')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Approve and send a drafted reply (or your own text); a comment is answered once only' })
  async sendCommentReply(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SocialCommentSendDto,
  ) {
    return this.commentAgent.send(await this.businessId(apiKey), id, dto.text);
  }

  @Post('comment-agent/comments/:id/dismiss')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Take a comment off the queue without replying' })
  async dismissComment(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.commentAgent.dismiss(await this.businessId(apiKey), id);
  }

  @Get('comment-agent/:accountId/settings')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Comment agent settings and knowledge base of an Instagram/Facebook account' })
  async agentSettings(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.commentAgent.getSettings(await this.businessId(apiKey), accountId);
  }

  @Put('comment-agent/:accountId/settings')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Save comment agent settings and knowledge base' })
  async saveAgentSettings(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: SocialAgentSettingsDto,
  ) {
    return this.commentAgent.saveSettings(await this.businessId(apiKey), accountId, dto);
  }

  @Get('approvals')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Posts waiting for approval, and ones sent back for changes' })
  async approvalQueue(@CurrentApiKey() apiKey: ApiKey) {
    return this.approval.queue(await this.businessId(apiKey));
  }

  @Post('posts/:id/decision')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Approve a post so it can publish, or send it back with what to change' })
  async decidePost(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SocialPostDecisionDto,
  ) {
    return this.approval.decide(
      await this.businessId(apiKey),
      id,
      dto.decision,
      apiKey?.name || 'admin',
      dto.note,
      'dashboard',
      undefined,
      dto.updatedAt,
    );
  }

  @Post('posts/:id/approval-link')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'One-use link (7 days) the client opens to approve or reject this post' })
  async approvalLink(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    return this.approval.createLink(await this.businessId(apiKey), id, serverOriginFor(req));
  }

  @Put('posts/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Update post caption, media or schedule' })
  async updatePost(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSocialPostDto,
  ) {
    return this.socialService.updatePost(await this.businessId(apiKey), id, dto);
  }

  @Post('posts/:id/publish-now')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Publish post immediately to Instagram or Facebook' })
  async publishPostNow(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.socialService.publishPostNow(await this.businessId(apiKey), id);
  }

  @Post('posts/:id/resolve')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Say whether a post with status "unknown" is live, after looking at the account' })
  async resolvePost(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolvePostDto,
  ) {
    return this.socialService.resolveUnknownPost(await this.businessId(apiKey), id, dto.live);
  }

  @Delete('posts/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Delete scheduled or draft post' })
  async deletePost(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    await this.socialService.deletePost(await this.businessId(apiKey), id);
    return { success: true };
  }

  // --- RULES ---
  @Get('rules')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'List comment auto-reply & like rules' })
  async listRules(@CurrentApiKey() apiKey: ApiKey) {
    return this.socialService.listRules(await this.businessId(apiKey));
  }

  @Post('rules')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Create auto-reply & like rule' })
  async createRule(@CurrentApiKey() apiKey: ApiKey, @Body() dto: CreateCommentRuleDto) {
    return this.socialService.createRule(await this.businessId(apiKey), dto);
  }

  @Put('rules/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Update auto-reply & like rule' })
  async updateRule(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCommentRuleDto,
  ) {
    return this.socialService.updateRule(await this.businessId(apiKey), id, dto);
  }

  @Patch('rules/:id/toggle')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Enable or disable rule' })
  async toggleRule(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ToggleCommentRuleDto,
  ) {
    return this.socialService.toggleRule(await this.businessId(apiKey), id, dto.enabled);
  }

  @Delete('rules/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Delete comment rule' })
  async deleteRule(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    await this.socialService.deleteRule(await this.businessId(apiKey), id);
    return { success: true };
  }

  // --- SIMULATION & LOGS ---
  @AiDailyLimit('text')
  @Post('simulate-comment')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Simulate comment text against rules for instant testing' })
  async simulateComment(@CurrentApiKey() apiKey: ApiKey, @Body() dto: SimulateCommentDto) {
    return this.socialService.simulateComment(await this.businessId(apiKey), dto);
  }

  @Get('logs')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'List comment activity logs' })
  async listLogs(@CurrentApiKey() apiKey: ApiKey, @Query('limit') limit?: string) {
    return this.socialService.listLogs(await this.businessId(apiKey), Number(limit) || 50);
  }

  // --- INBOX (Instagram DMs, Messenger) ---
  @Get('inbox')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Instagram or Facebook conversations, newest first' })
  async listInbox(@CurrentApiKey() apiKey: ApiKey, @Query('platform') platform: string) {
    const p: SocialPlatform = platform === 'facebook' ? 'facebook' : 'instagram';
    return this.inbox.listThreads(await this.businessId(apiKey), p);
  }

  @Get('inbox/broadcast-audience')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'How many Instagram / Facebook customers a broadcast would reach now (24-hour window)' })
  async broadcastAudience(@CurrentApiKey() apiKey: ApiKey, @Query('platform') platform: string) {
    const p: SocialPlatform = platform === 'facebook' ? 'facebook' : 'instagram';
    return { count: (await this.inbox.broadcastAudience(await this.businessId(apiKey), p)).length };
  }

  @Post('inbox/broadcast')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: "Message every Instagram / Facebook customer inside Meta's 24-hour window" })
  async broadcast(@CurrentApiKey() apiKey: ApiKey, @Body() dto: SocialBroadcastDto) {
    return this.inbox.broadcast(await this.businessId(apiKey), dto.platform, dto.text);
  }

  @Get('inbox/:accountId/:threadId')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Messages of one Instagram / Facebook conversation' })
  async listInboxMessages(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('threadId') threadId: string,
  ) {
    return this.inbox.listMessages(await this.businessId(apiKey), accountId, threadId);
  }

  @Post('inbox/:accountId/:threadId')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Reply in an Instagram / Facebook conversation' })
  async sendInboxMessage(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('threadId') threadId: string,
    @Body() dto: SendSocialMessageDto,
  ) {
    return this.inbox.sendMessage(await this.businessId(apiKey), accountId, threadId, dto.text, { automated: false });
  }

  @Post('inbox/:accountId/:threadId/media')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Send a photo, video, audio or file in an Instagram / Facebook conversation' })
  async sendInboxMedia(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Param('threadId') threadId: string,
    @Body() dto: SendSocialMediaDto,
  ) {
    return this.inbox.sendMedia(await this.businessId(apiKey), accountId, threadId, dto);
  }
}
