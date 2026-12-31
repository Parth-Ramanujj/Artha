import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Optional,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import * as express from 'express';
import { Public, RequireRole, CurrentApiKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { BusinessService } from '../business/business.service';
import { AiCallingService } from './ai-calling.service';
import { CallOutcomeService } from './call-outcome.service';
import { CallRunnerService } from './call-runner.service';
import { DialerService } from './dialer.service';
import { serverOriginFor } from '../integrations/google/google.controller';
import { ProviderSettingsService } from './provider-settings.service';
import { AiCallingLogService, aiCallingLog } from './ai-calling-log.service';
import { TwilioGatherService } from './twilio-gather.service';
import { effectiveEngines, hasGroqEnvKey, SECRET_NAMES, type SecretName } from './provider-settings';
import { parseContactsFile } from './contacts';
import { DASHBOARD_DAYS, type DashboardDays } from './call-dashboard';
import { isValidTwilioSignature } from './twilio.client';
import { BROWSER_STREAM_PATH } from './media-gateway.service';
import {
  BatchActionDto,
  CreateBatchDto,
  DraftScriptDto,
  DeleteNumberDto,
  PublicUrlDto,
  QueueCallDto,
  SaveProviderSecretDto,
  TestCallDto,
  VoiceAgentDto,
  RecordingDto,
} from './dto/ai-calling.dto';
import { createLogger } from '../../common/services/logger.service';

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

@ApiTags('ai-calling')
@Controller('ai-calling')
@RequireActiveBusiness()
export class AiCallingController {
  private readonly logger = createLogger('AiCallingController');

  constructor(
    private readonly calling: AiCallingService,
    private readonly outcome: CallOutcomeService,
    private readonly runner: CallRunnerService,
    private readonly businessService: BusinessService,
    private readonly providerSettings: ProviderSettingsService,
    private readonly dialer: DialerService,
    @Optional() private readonly logService: AiCallingLogService = aiCallingLog as unknown as AiCallingLogService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Get('setup')
  @ApiOperation({ summary: 'Which keys, Twilio and public address settings are ready for AI calls' })
  async setup(@Req() req: express.Request, @CurrentApiKey() apiKey: ApiKey, @Query('fresh') fresh?: string) {
    // The caller's own business: its own keys where it has them, the platform's for the rest.
    const status = await this.calling.setupStatus(fresh === 'true', await this.businessId(apiKey));
    // This server is usually already public (e.g. on Render): offer its own https address as the default.
    const origin = serverOriginFor(req);
    return { ...status, suggestedPublicUrl: /^https:\/\//.test(origin) ? origin : null };
  }

  @Put('public-url')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Save the public https address (tunnel) Twilio uses to reach this server' })
  async setPublicUrl(@Body() dto: PublicUrlDto) {
    return { publicUrl: await this.calling.setPublicUrl(dto.url) };
  }

  @Get('providers')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({
    summary: 'Speech and language engines in use, and which keys are set (values never returned)',
    description: "Without businessId: the platform setup. With it: that business (its own keys, else the platform's).",
  })
  async providers(@Query('businessId', new ParseUUIDPipe({ optional: true })) businessId?: string) {
    return this.providersState(await this.scope(businessId));
  }

  /** A business the super admin picked (404 if unknown), or null for the platform setup. */
  private async scope(businessId?: string): Promise<string | null> {
    if (!businessId) return null;
    await this.businessService.findOne(businessId);
    return businessId;
  }

  /** Saved choices, which keys are set, and what the next call really uses (no key values). */
  private async providersState(businessId: string | null) {
    const [config, secrets, creds] = await Promise.all([
      this.providerSettings.config(businessId),
      this.providerSettings.secretStatus(businessId),
      this.providerSettings.telephony(businessId),
    ]);
    // Only ask Twilio for its account type when Twilio is the line in use.
    const gather = creds.active === 'twilio' && (await this.dialer.resolveTwilioMode(businessId)) === 'gather';
    const has = Object.fromEntries(SECRET_NAMES.map(n => [n, secrets[n] !== 'missing'])) as Record<SecretName, boolean>;
    return { config, secrets, effective: effectiveEngines(config, has, hasGroqEnvKey(), gather) };
  }

  @Get('elevenlabs/voices')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'List voices available in the configured ElevenLabs account' })
  async elevenLabsVoices(@Query('businessId', new ParseUUIDPipe({ optional: true })) businessId?: string) {
    return this.providerSettings.listElevenLabsVoices(await this.scope(businessId));
  }

  @Put('providers')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Choose the speech and language engines; applies to the next call' })
  async saveProviders(
    @Body() body: Record<string, unknown>,
    @Query('businessId', new ParseUUIDPipe({ optional: true })) businessId?: string,
  ) {
    const scope = await this.scope(businessId);
    await this.providerSettings.saveConfig(body ?? {}, scope);
    return this.providersState(scope);
  }

  @Put('providers/secrets/:name')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Save an API key (encrypted). Send value null to remove the saved key.' })
  async saveSecret(
    @Param('name') name: string,
    @Body() body: SaveProviderSecretDto,
    @Query('businessId', new ParseUUIDPipe({ optional: true })) businessId?: string,
  ) {
    if (!(SECRET_NAMES as readonly string[]).includes(name)) throw new BadRequestException('Unknown key name');
    const scope = await this.scope(businessId);
    await this.providerSettings.saveSecret(name as SecretName, body?.value ?? null, scope);
    return this.providersState(scope);
  }

  @Get('dashboard')
  @ApiOperation({ summary: "This business's calls for today, 7 or 30 days: totals, outcomes and one row per day" })
  async dashboard(@CurrentApiKey() apiKey: ApiKey, @Query('days') days?: string) {
    const span = days === undefined ? 7 : Number(days);
    if (!(DASHBOARD_DAYS as readonly number[]).includes(span)) {
      throw new BadRequestException('days must be 1, 7 or 30');
    }
    return this.calling.dashboard(await this.businessId(apiKey), span as DashboardDays);
  }

  @Get('stats')
  async stats(@CurrentApiKey() apiKey: ApiKey) {
    return this.calling.stats(await this.businessId(apiKey));
  }

  // ── agents ──

  @Get('agents')
  async listAgents(@CurrentApiKey() apiKey: ApiKey) {
    return this.calling.listAgents(await this.businessId(apiKey));
  }

  @Post('agents')
  @RequireRole(ApiKeyRole.OPERATOR)
  async createAgent(@Body() dto: VoiceAgentDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.calling.createAgent(await this.businessId(apiKey), dto);
  }

  @Post('agents/draft-script')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: "The AI writes an agent's script, opening line and lead rule; nothing is saved" })
  async draftScript(@Body() dto: DraftScriptDto, @CurrentApiKey() apiKey: ApiKey) {
    const agent = await this.calling.getAgent(await this.businessId(apiKey), dto.agentId);
    return this.outcome.draftScript(agent.model, dto);
  }

  @Put('agents/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async updateAgent(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VoiceAgentDto,
    @CurrentApiKey() apiKey: ApiKey,
  ) {
    return this.calling.updateAgent(await this.businessId(apiKey), id, dto);
  }

  @Delete('agents/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAgent(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    await this.calling.deleteAgent(await this.businessId(apiKey), id);
  }

  @Get('agents/:id/recording')
  @ApiOperation({ summary: 'The recorded voice this agent plays, as base64 of 8 kHz mu-law' })
  async getRecording(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    return this.calling.getRecording(await this.businessId(apiKey), id);
  }

  @Put('agents/:id/recording')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Play this recorded voice on the calls of an agent instead of the AI talking' })
  async setRecording(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordingDto,
    @CurrentApiKey() apiKey: ApiKey,
  ) {
    return this.calling.setRecording(await this.businessId(apiKey), id, dto);
  }

  @Delete('agents/:id/recording')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Remove the recorded voice; the AI talks again' })
  async deleteRecording(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    return this.calling.setRecording(await this.businessId(apiKey), id, null);
  }

  // ── calls ──

  @Post('calls')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Queue an AI call to one number (e.g. a lead)' })
  async queueCall(@Body() dto: QueueCallDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.calling.queueCall(await this.businessId(apiKey), dto);
  }

  @Get('calls')
  async listCalls(
    @CurrentApiKey() apiKey: ApiKey,
    @Query('status') status?: string,
    @Query('verified') verified?: string,
    @Query('batchId') batchId?: string,
    @Query('search') search?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
    @Query('offset', new ParseIntPipe({ optional: true })) offset?: number,
  ) {
    return this.calling.listCalls(await this.businessId(apiKey), {
      status: status || undefined,
      verified: verified === 'true' ? true : verified === 'false' ? false : undefined,
      batchId: batchId || undefined,
      search,
      limit,
      offset,
    });
  }

  @Get('calls/:id')
  async getCall(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    return this.calling.getCall(await this.businessId(apiKey), id);
  }

  @Post('calls/:id/cancel')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Cancel a queued call, or end one that is ringing or in progress' })
  async cancelCall(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    return this.dialer.endCall(await this.businessId(apiKey), id);
  }

  @Delete('calls/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete what is known from a call: number, name, conversation and summary' })
  async deleteCall(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    await this.calling.deleteCall(await this.businessId(apiKey), id);
  }

  // POST with a body: a phone number in the address would end up in access logs.
  @Post('calls/delete-number')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Delete every call with one number; an opt-out of that number is kept' })
  async deleteNumber(@Body() dto: DeleteNumberDto, @CurrentApiKey() apiKey: ApiKey) {
    return { deleted: await this.calling.deleteCallsOfNumber(await this.businessId(apiKey), dto.phone) };
  }

  @Post('calls/:id/whatsapp')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "Send the agent's WhatsApp follow-up to this call's contact" })
  async sendWhatsapp(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    return this.outcome.sendWhatsapp(await this.businessId(apiKey), id);
  }

  // ── lists ──

  @Post('uploads/preview')
  @RequireRole(ApiKeyRole.OPERATOR)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Read phone numbers and names from an .xlsx or .csv file' })
  async previewUpload(@UploadedFile() file?: { buffer?: Buffer; originalname?: string }) {
    if (!file?.buffer) throw new BadRequestException('Choose an .xlsx or .csv file');
    try {
      return await parseContactsFile(file.originalname ?? 'upload.csv', file.buffer);
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Could not read this file');
    }
  }

  @Post('batches')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Start calling a list of numbers' })
  async createBatch(@Body() dto: CreateBatchDto, @CurrentApiKey() apiKey: ApiKey) {
    const batch = await this.calling.createBatch(await this.businessId(apiKey), {
      ...dto,
      contacts: dto.contacts.map(c => ({ phone: c.phone, name: c.name ?? null })),
    });
    // Who said these people may be called, should anyone ask later.
    this.logger.log(`Call list ${batch.id}: permission to call confirmed with API key ${apiKey?.id}`);
    return batch;
  }

  @Get('batches')
  async listBatches(@CurrentApiKey() apiKey: ApiKey) {
    return this.calling.listBatches(await this.businessId(apiKey));
  }

  @Post('batches/:id/action')
  @RequireRole(ApiKeyRole.OPERATOR)
  async batchAction(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: BatchActionDto,
    @CurrentApiKey() apiKey: ApiKey,
  ) {
    const businessId = await this.businessId(apiKey);
    if (dto.action === 'stop') return this.dialer.stopBatch(businessId, id);
    return this.calling.setBatchStatus(businessId, id, dto.action);
  }

  // ── browser test call ──

  @Post('test-call')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Start a test conversation with the agent from the browser microphone' })
  async startTestCall(@Body() dto: TestCallDto, @CurrentApiKey() apiKey: ApiKey) {
    const call = await this.calling.createTestCall(await this.businessId(apiKey), dto.agentId);
    return { callId: call.id, token: this.runner.tokens.issue(call.id, 60_000), path: BROWSER_STREAM_PATH };
  }

  @Get('test-calls')
  async listTestCalls(@CurrentApiKey() apiKey: ApiKey) {
    return this.calling.listTestCalls(await this.businessId(apiKey));
  }

  // ── logs & diagnostics ──

  @Get('logs')
  @ApiOperation({ summary: 'Realtime diagnostic events, error logs, and recent failed calls' })
  async getLogs(
    @CurrentApiKey() apiKey: ApiKey,
    @Query('level') level?: string,
    @Query('subsystem') subsystem?: string,
    @Query('search') search?: string,
    @Query('callId') callId?: string,
    @Query('limit', new ParseIntPipe({ optional: true })) limit?: number,
  ) {
    const businessId = await this.businessId(apiKey);
    const result = this.logService.query({ level, subsystem, search, callId, limit }, await this.logScope(apiKey));
    const recentFailedCalls = await this.logService.getRecentFailedCalls(businessId, 20);
    return { ...result, recentFailedCalls };
  }

  @Post('logs/clear')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Clear in-memory live diagnostic logs (a business key clears only its own calls)' })
  async clearLogs(@CurrentApiKey() apiKey: ApiKey) {
    this.logService.clear(await this.logScope(apiKey));
    return { cleared: true };
  }

  /**
   * The live log is shared by the whole server. A business key sees and clears only lines of its own
   * calls; server-wide lines (Twilio, speech providers) are for the super admin, whose key has no business.
   */
  private async logScope(apiKey?: ApiKey): Promise<Set<string> | null> {
    return apiKey?.businessId ? this.logService.callIdsOf(apiKey.businessId) : null;
  }

  // Probes the server-wide Twilio and speech provider keys, which only the super admin can change.
  @Get('diagnostics')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Run full system reachability & engine health check' })
  async diagnostics(@Query('businessId', new ParseUUIDPipe({ optional: true })) businessId?: string) {
    return this.logService.runDiagnostics({ businessId: await this.scope(businessId) });
  }
}

/** Twilio's call status callbacks. Public, but every request must carry Twilio's signature. */
@ApiTags('ai-calling')
@Controller('ai-calling/twilio')
export class AiCallingTwilioController {
  private readonly logger = createLogger('AiCallingTwilio');

  constructor(
    private readonly calling: AiCallingService,
    private readonly dialer: DialerService,
    private readonly runner: CallRunnerService,
    private readonly providerSettings: ProviderSettingsService,
    @Optional() private readonly gather?: TwilioGatherService,
  ) {}

  /**
   * Every Twilio request carries an HMAC of the exact URL it called; reject anything else. The platform and
   * each business with its own Twilio account have their own token: returns whose matched (null = platform).
   */
  private async assertFromTwilio(
    body: Record<string, string>,
    req: express.Request,
    what: string,
  ): Promise<string | null> {
    const publicUrl = await this.calling.getPublicUrl();
    const signature = req.headers['x-twilio-signature'];
    if (!publicUrl) {
      this.logger.warn(`Rejected a Twilio ${what} request: no public address is set`);
      throw new ForbiddenException('Set the public https address in AI Calling setup first');
    }
    const tokens = await this.providerSettings.twilioSignatureTokens(body?.AccountSid);
    const match = tokens.find(t =>
      isValidTwilioSignature(
        t.authToken,
        `${publicUrl}${req.originalUrl}`,
        body ?? {},
        typeof signature === 'string' ? signature : undefined,
      ),
    );
    if (!match) {
      this.logger.warn(`Rejected a Twilio ${what} request with a bad signature`, {
        signedUrl: publicUrl ? `${publicUrl}${req.originalUrl.replace(/key=[^&]+/, 'key=…')}` : null,
        params: Object.keys(body ?? {})
          .sort()
          .join(','),
      });
      throw new ForbiddenException(
        'Invalid Twilio signature. The public address in AI Calling setup must be the exact address Twilio calls (same host, no trailing slash).',
      );
    }
    return match.businessId;
  }

  @Public()
  @Post('twiml')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'text/xml')
  async twiml(
    @Body() body: Record<string, string>,
    @Query('callId') callId: string | undefined,
    @Query('key') key: string | undefined,
    @Req() req: express.Request,
  ): Promise<string> {
    // The URL carries a key only we can make for this call; Twilio's signature is the fallback.
    if (!this.runner.tokens.isCallKey(callId, key)) await this.assertFromTwilio(body, req, 'TwiML');
    return this.dialer.answerXml('twilio', callId, body?.CallSid, body?.AnsweredBy);
  }

  /** Speech Recognition turn webhook for Twilio Free Trial / Gather calls. */
  @Public()
  @Post('gather')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'text/xml')
  async gatherTurn(
    @Body() body: Record<string, string>,
    @Query('callId') callId: string | undefined,
    @Query('key') key: string | undefined,
    @Query('silent') silent: string | undefined,
    @Req() req: express.Request,
  ): Promise<string> {
    if (!this.runner.tokens.isCallKey(callId, key)) await this.assertFromTwilio(body, req, 'gather');
    const publicUrl = await this.calling.getPublicUrl();
    if (!this.gather || !publicUrl) {
      return '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';
    }
    return this.gather.handleTurn(callId, body ?? {}, publicUrl, silent === '1');
  }

  /** Serves pre-synthesized AI speech WAV clips to Twilio <Play>; protected by per-clip HMAC key. */
  @Public()
  @Get('audio/:clipId')
  audioClip(
    @Param('clipId') clipId: string,
    @Query('key') key: string | undefined,
    @Res() res: express.Response,
  ): void {
    if (!this.runner.tokens.isCallKey(clipId, key)) {
      throw new ForbiddenException('Invalid audio clip key');
    }
    const clip = this.gather?.getAudioClip(clipId);
    if (!clip) {
      throw new NotFoundException('Audio clip expired or missing');
    }
    res.setHeader('Content-Type', clip.contentType);
    res.setHeader('Cache-Control', 'no-store');
    res.status(HttpStatus.OK).send(clip.data);
  }

  /** Twilio Media Stream events for a call; logged, because a stream error is otherwise invisible. */
  @Public()
  @Post('stream-status')
  @HttpCode(HttpStatus.NO_CONTENT)
  async streamStatus(
    @Body() body: Record<string, string>,
    @Query('callId') callId: string | undefined,
    @Query('key') key: string | undefined,
    @Req() req: express.Request,
  ): Promise<void> {
    if (!this.runner.tokens.isCallKey(callId, key)) await this.assertFromTwilio(body, req, 'stream status');
    const event = body?.StreamEvent ?? 'unknown';
    const detail = body?.StreamError ? ` — ${body.StreamError}` : '';
    if (event === 'stream-error') this.logger.warn(`Twilio stream error for call ${callId}${detail}`);
    else this.logger.log(`Twilio stream ${event} for call ${callId}${detail}`);
    await this.dialer.onStreamEvent(callId, event, body?.StreamError);
  }

  @Public()
  @Post('status')
  @HttpCode(HttpStatus.NO_CONTENT)
  async status(@Body() body: Record<string, string>, @Req() req: express.Request): Promise<void> {
    const businessId = await this.assertFromTwilio(body, req, 'status callback');
    await this.dialer.onTwilioStatus(body, businessId);
  }
}

/**
 * Plivo and Exotel callbacks. Public, but each URL carries a key only this server can make for that one
 * call (Exotel does not sign its requests), so a forged request, or one for another call, is refused.
 */
@ApiTags('ai-calling')
@Controller('ai-calling/voice')
export class AiCallingVoiceController {
  constructor(
    private readonly dialer: DialerService,
    private readonly runner: CallRunnerService,
  ) {}

  private assertKey(callId: string | undefined, key: string | undefined): string {
    if (!callId || !this.runner.tokens.isCallKey(callId, key)) throw new ForbiddenException('Invalid call key');
    return callId;
  }

  /** Plivo fetches this when the call is answered; it connects the call to the audio stream. */
  @Public()
  @Post('plivo/answer')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'text/xml')
  async plivoAnswer(
    @Body() body: Record<string, string>,
    @Query('callId') callId: string | undefined,
    @Query('key') key: string | undefined,
  ): Promise<string> {
    return this.dialer.answerXml('plivo', this.assertKey(callId, key), body?.CallUUID || undefined);
  }

  @Public()
  @Post(':provider/status')
  @HttpCode(HttpStatus.NO_CONTENT)
  async status(
    @Param('provider') provider: string,
    @Body() body: Record<string, unknown>,
    @Query('callId') callId: string | undefined,
    @Query('key') key: string | undefined,
  ): Promise<void> {
    if (provider !== 'plivo' && provider !== 'exotel') throw new NotFoundException();
    await this.dialer.onProviderStatus(provider, this.assertKey(callId, key), body ?? {});
  }
}
