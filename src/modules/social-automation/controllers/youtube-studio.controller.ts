import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import * as os from 'os';
import * as path from 'path';
import { AiDailyLimit } from '../../../common/utils/ai-daily-limit';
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
  AiMetadataDto,
  BulkReplaceDto,
  ReplyCommentDto,
  ResolveChannelDto,
  SplitVideoDto,
} from '../dto/youtube-studio.dto';
import { sanitizeSettings } from '../youtube-studio.helpers';
import { CleanUploadInterceptor } from '../services/clean-upload.interceptor';
import { maxSourceBytes, YoutubeStudioService } from '../youtube-studio.service';

@ApiTags('youtube-studio')
@Controller('social-automation/youtube')
@RequireActiveBusiness()
@RequireUnscopedKey()
export class YoutubeStudioController {
  constructor(
    private readonly studio: YoutubeStudioService,
    private readonly businessService: BusinessService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Get(':accountId/settings')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'YouTube channel settings and today’s quota use' })
  async getSettings(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.studio.getSettings(await this.businessId(apiKey), accountId);
  }

  @Put(':accountId/settings')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Save footer, moderation, WhatsApp alerts and competitors' })
  async saveSettings(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() body: Record<string, unknown>,
  ) {
    // Every field is type-checked and capped in sanitizeSettings.
    const businessId = await this.businessId(apiKey);
    const { sessionId } = sanitizeSettings(body).alerts;
    if (sessionId && sessionId !== (await this.studio.getSettings(businessId, accountId)).settings.alerts.sessionId) {
      await this.businessService.assertSessionUsable(apiKey, sessionId);
    }
    return this.studio.saveSettings(businessId, accountId, body);
  }

  @Get(':accountId/stats')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Channel numbers and the latest videos' })
  async stats(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.studio.stats(await this.businessId(apiKey), accountId);
  }

  @Post(':accountId/report')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Send the weekly report to the owner on WhatsApp now' })
  async report(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.studio.sendReport(await this.businessId(apiKey), accountId);
  }

  @Get(':accountId/playlists')
  @RequireRole(ApiKeyRole.OPERATOR)
  async playlists(@CurrentApiKey() apiKey: ApiKey, @Param('accountId', ParseUUIDPipe) accountId: string) {
    return this.studio.playlists(await this.businessId(apiKey), accountId);
  }

  @Post(':accountId/resolve-channel')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Look up a competitor channel by link, @handle or id' })
  async resolveChannel(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: ResolveChannelDto,
  ) {
    return this.studio.resolveChannel(await this.businessId(apiKey), accountId, dto.input);
  }

  @Post(':accountId/bulk-replace')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Find and replace text in the descriptions of the latest 200 videos' })
  async bulkReplace(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() dto: BulkReplaceDto,
  ) {
    return this.studio.bulkReplace(
      await this.businessId(apiKey),
      accountId,
      dto.find,
      dto.replace,
      dto.dryRun !== false,
    );
  }

  @Post('split')
  @RequireRole(ApiKeyRole.OPERATOR)
  @UseInterceptors(
    CleanUploadInterceptor,
    FileInterceptor('file', {
      dest: path.join(os.tmpdir(), 'openwa-split-uploads'),
      limits: { fileSize: maxSourceBytes() },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Split a long video into parts and schedule them as a YouTube series' })
  async split(@CurrentApiKey() apiKey: ApiKey, @Body() dto: SplitVideoDto, @UploadedFile() file?: { path?: string }) {
    return this.studio.startSplit(await this.businessId(apiKey), dto, file?.path);
  }

  @Get('split-jobs')
  @RequireRole(ApiKeyRole.OPERATOR)
  async jobs(@CurrentApiKey() apiKey: ApiKey) {
    return this.studio.listJobs(await this.businessId(apiKey));
  }

  @Get('split-jobs/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  async job(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.studio.job(await this.businessId(apiKey), id);
  }

  @AiDailyLimit('text')
  @Post('ai-metadata')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'AI title, description and tags from notes about the video' })
  async aiMetadata(@Body() dto: AiMetadataDto) {
    return this.studio.aiMetadata(dto.notes, dto.language);
  }

  @Get('comments/unanswered')
  @RequireRole(ApiKeyRole.OPERATOR)
  async unanswered(@CurrentApiKey() apiKey: ApiKey) {
    return this.studio.unanswered(await this.businessId(apiKey));
  }

  @Post('comments/:logId/reply')
  @RequireRole(ApiKeyRole.OPERATOR)
  async reply(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('logId', ParseUUIDPipe) logId: string,
    @Body() dto: ReplyCommentDto,
  ) {
    return this.studio.replyToComment(await this.businessId(apiKey), logId, dto.text);
  }
}
