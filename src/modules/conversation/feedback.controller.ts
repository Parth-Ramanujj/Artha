import { Controller, Get, Post, Delete, Body, Param, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { CurrentApiKey, OwnBusinessAdmin, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { ownersOf } from './owners';
import { numberLimit } from '../../common/security/session-scope';
import { FeedbackService } from './feedback.service';
import { CreateFeedbackDto, SubmitFeedbackViaWhatsAppDto } from './dto/feedback.dto';

@ApiTags('feedback')
@Controller('feedback')
@RequireActiveBusiness()
export class FeedbackController {
  constructor(
    private readonly feedbackService: FeedbackService,
    private readonly businessService: BusinessService,
  ) {}

  /** The business ids whose feedback the key may use; new rows get the first. */
  private owners(apiKey: { businessId?: string | null }): Promise<string[]> {
    return ownersOf(this.businessService, apiKey.businessId ?? '');
  }

  @Get()
  @ApiOperation({ summary: 'List feedback entries' })
  async findAll(
    @CurrentApiKey() apiKey: ApiKey,
    @Query('agentName') agentName?: string,
    @Query('minRating') minRating?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.feedbackService.findAll(await this.owners(apiKey), {
      numbers: numberLimit(apiKey),
      agentName,
      minRating: minRating ? parseInt(minRating, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
  }

  @Get('stats')
  @ApiOperation({ summary: 'Get feedback statistics and agent ratings' })
  async getStats(@CurrentApiKey() apiKey: ApiKey) {
    return this.feedbackService.getStats(await this.owners(apiKey), numberLimit(apiKey));
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get feedback by ID' })
  async findOne(@CurrentApiKey() apiKey: ApiKey, @Param('id') id: string) {
    return this.feedbackService.findOne(id, await this.owners(apiKey), numberLimit(apiKey));
  }

  @Post()
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Submit feedback' })
  @ApiResponse({ status: 201 })
  async create(@CurrentApiKey() apiKey: ApiKey, @Body() dto: CreateFeedbackDto) {
    // A key limited to some numbers must say which of them the feedback is about.
    if (dto.sessionId || numberLimit(apiKey)?.length) {
      await this.businessService.assertSessionUsable(apiKey, dto.sessionId ?? '');
    }
    return this.feedbackService.create((await this.owners(apiKey))[0], dto);
  }

  @Post('request-via-whatsapp')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Send feedback request via WhatsApp message' })
  async requestViaWhatsApp(@CurrentApiKey() apiKey: ApiKey, @Body() dto: SubmitFeedbackViaWhatsAppDto) {
    await this.businessService.assertSessionUsable(apiKey, dto.sessionId);
    return this.feedbackService.requestFeedbackViaWhatsApp((await this.owners(apiKey))[0], dto);
  }

  @Delete(':id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete feedback' })
  async remove(@CurrentApiKey() apiKey: ApiKey, @Param('id') id: string) {
    await this.feedbackService.remove(id, await this.owners(apiKey), numberLimit(apiKey));
  }
}
