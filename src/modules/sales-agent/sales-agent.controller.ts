import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentApiKey, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { BusinessService } from '../business/business.service';
import { SalesAgentService } from './sales-agent.service';
import {
  AddProspectsDto,
  ConversationReplyDto,
  ConversationStatusDto,
  DiscoverDto,
  LookupDto,
  PauseSendingDto,
  RegionsQueryDto,
  EditOutboxDto,
  UpdateSalesAgentConfigDto,
  WhatsappTemplateDto,
  SendNowDto,
  LeadIdsDto,
  WebSearchDto,
} from './dto/sales-agent.dto';
import { webSearch } from './web-search';

/** Sales agent: business-wide (it can use any of the business's numbers), so session-restricted keys are fenced out. */
@ApiTags('sales-agent')
@Controller('sales-agent')
@RequireActiveBusiness()
@RequireUnscopedKey()
export class SalesAgentController {
  constructor(
    private readonly agent: SalesAgentService,
    private readonly businessService: BusinessService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Get('overview')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Pipeline counts, channel status and what needs a person' })
  async overview(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.overview(await this.businessId(apiKey));
  }

  @Get('config')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Sales agent settings and the channels this build includes' })
  async getConfig(@CurrentApiKey() apiKey: ApiKey) {
    return {
      config: await this.agent.getConfig(await this.businessId(apiKey)),
      channels: this.agent.availableChannels(),
    };
  }

  @Put('config')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Update settings. Turning approval off needs confirm: "autopilot"' })
  async updateConfig(@CurrentApiKey() apiKey: ApiKey, @Body() dto: UpdateSalesAgentConfigDto) {
    return this.agent.updateConfig(await this.businessId(apiKey), dto);
  }

  // Apart from the settings above, so the people whose name the messages go out in can always stop them.
  @Post('pause')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Stop or resume sending, also in the middle of a cycle' })
  async pause(@CurrentApiKey() apiKey: ApiKey, @Body() dto: PauseSendingDto) {
    return this.agent.setPaused(await this.businessId(apiKey), dto.paused);
  }

  @Post('run')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Run one cycle now (read replies, profile, write, send)' })
  async run(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.runNow(await this.businessId(apiKey));
  }

  @Get('searches')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Discover searches, newest first' })
  async searches(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.listSearches(await this.businessId(apiKey));
  }

  @Get('searches/export')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Download searches as one .xlsx, a sheet per search (all, or ?id= for one)' })
  async exportSearches(
    @CurrentApiKey() apiKey: ApiKey,
    @Res() res: Response,
    @Query('id', new ParseUUIDPipe({ optional: true })) id?: string,
  ) {
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="businesses-${new Date().toISOString().slice(0, 10)}.xlsx"`,
    });
    await this.agent.exportSearches(await this.businessId(apiKey), res, id);
  }

  @Delete('searches')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Delete every finished search and the businesses it found' })
  async deleteSearches(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.deleteSearches(await this.businessId(apiKey));
  }

  @Delete('searches/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Delete one search and the businesses it found' })
  async deleteSearch(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.agent.deleteSearches(await this.businessId(apiKey), id);
  }

  @Get('searches/:id/companies')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'The businesses one search found' })
  async searchCompanies(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.agent.searchCompanies(await this.businessId(apiKey), id);
  }

  @Get('companies')
  @RequireRole(ApiKeyRole.OPERATOR)
  async companies(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.listCompanies(await this.businessId(apiKey));
  }

  @Post('discover')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Start finding businesses (runs in the background) and add the new ones as companies' })
  async discover(@CurrentApiKey() apiKey: ApiKey, @Body() dto: DiscoverDto) {
    return this.agent.discover(await this.businessId(apiKey), dto);
  }

  @Post('lookup')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary:
      'Businesses with a phone in one pincode, returned and not saved (they never become leads here). Counts as one lead in the plan limit',
  })
  async lookup(@CurrentApiKey() apiKey: ApiKey, @Body() dto: LookupDto) {
    return this.agent.lookup(await this.businessId(apiKey), dto);
  }

  @Get('regions')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "A country's states, or the districts/talukas/places inside a region" })
  regions(@Query() q: RegionsQueryDto) {
    return this.agent.regions(q.country, q.parent);
  }

  @Get('discover/status')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Progress of the running (or last) search' })
  async discoverStatus(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.discoverStatus(await this.businessId(apiKey));
  }

  @Post('discover/stop')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Stop the running search; what it already found is kept' })
  async stopDiscover(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.stopDiscover(await this.businessId(apiKey));
  }

  @Post('web-search')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Search the web or one social platform (no key); hits show any phone or email they list' })
  async webSearch(@Body() dto: WebSearchDto) {
    try {
      return await webSearch(dto.query, dto.platform ?? 'web', dto.limit ?? 40, dto.place ?? '');
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Web search failed');
    }
  }

  @Get('prospects')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary:
      'The newest prospects; ?q= finds part of a name, business, phone or email. With ?page= as { items, total }',
  })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'q', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  async prospects(
    @CurrentApiKey() apiKey: ApiKey,
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
  ) {
    return this.agent.listProspects(await this.businessId(apiKey), { status, q, page });
  }

  @Post('prospects')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Add prospects by hand (phone with country code and/or email)' })
  async addProspects(@CurrentApiKey() apiKey: ApiKey, @Body() dto: AddProspectsDto) {
    return this.agent.addProspects(await this.businessId(apiKey), dto.prospects);
  }

  @Post('prospects/start')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Start outreach to chosen found businesses; the rest stay untouched' })
  async startOutreach(@CurrentApiKey() apiKey: ApiKey, @Body() dto: LeadIdsDto) {
    return this.agent.startOutreach(await this.businessId(apiKey), dto.ids);
  }

  @Post('prospects/:id/opt-out')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'This person said no elsewhere: never message them again' })
  async optOutProspect(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    await this.agent.optOutProspect(await this.businessId(apiKey), id);
  }

  @Delete('prospects/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireRole(ApiKeyRole.OPERATOR)
  async removeProspect(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    await this.agent.removeProspect(await this.businessId(apiKey), id);
  }

  @Get('outbox')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Messages: what goes out next first, or the newest sent. With ?page= as { items, total }' })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'page', required: false, type: Number })
  async outbox(
    @CurrentApiKey() apiKey: ApiKey,
    @Query('status') status?: string,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
  ) {
    return this.agent.listOutbox(await this.businessId(apiKey), status, page);
  }

  @Post('outbox/approve-all')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Approve every pending message except ones autopilot held for review' })
  async approveAll(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.approveAll(await this.businessId(apiKey));
  }

  @Post('outbox/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  async approve(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.agent.approve(await this.businessId(apiKey), id);
  }

  @Post('outbox/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  async reject(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string) {
    return this.agent.reject(await this.businessId(apiKey), id);
  }

  @Put('outbox/:id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Edit a message waiting for review (does not approve it)' })
  async edit(@CurrentApiKey() apiKey: ApiKey, @Param('id', ParseUUIDPipe) id: string, @Body() dto: EditOutboxDto) {
    return this.agent.edit(await this.businessId(apiKey), id, dto);
  }

  @Get('conversations')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Chats, those that need a person first. With ?page= as { items, total }' })
  @ApiQuery({ name: 'page', required: false, type: Number })
  async conversations(
    @CurrentApiKey() apiKey: ApiKey,
    @Query('page', new ParseIntPipe({ optional: true })) page?: number,
  ) {
    return this.agent.listConversations(await this.businessId(apiKey), page);
  }

  @Post('conversations/:id/reply')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary:
      'Write to the lead yourself in this chat (free text: only within 24 h on the Cloud API). 400 in quiet hours',
  })
  async replyInConversation(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConversationReplyDto,
  ) {
    return this.agent.replyInConversation(await this.businessId(apiKey), id, dto.text);
  }

  @Post('whatsapp/send')
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({
    summary: 'Message chosen leads on WhatsApp now (template outside the 24-hour window). 400 in quiet hours',
  })
  async sendNow(@CurrentApiKey() apiKey: ApiKey, @Body() dto: SendNowDto) {
    return this.agent.sendNow(await this.businessId(apiKey), dto.ids, dto.text);
  }

  @Get('whatsapp/templates')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Approved WhatsApp templates of the sales number, and the one first messages use' })
  async whatsappTemplates(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.whatsappTemplates(await this.businessId(apiKey));
  }

  @Put('whatsapp/template')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Pick the approved template first messages go out as (Cloud API numbers)' })
  async setWhatsappTemplate(@CurrentApiKey() apiKey: ApiKey, @Body() dto: WhatsappTemplateDto) {
    return this.agent.setWhatsappTemplate(await this.businessId(apiKey), dto);
  }

  @Put('conversations/:id/status')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Hand a conversation back to the agent (open), to a person, or close it' })
  async setConversationStatus(
    @CurrentApiKey() apiKey: ApiKey,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConversationStatusDto,
  ) {
    return this.agent.setConversationStatus(await this.businessId(apiKey), id, dto.status);
  }

  @Get('activity')
  @RequireRole(ApiKeyRole.OPERATOR)
  async activity(@CurrentApiKey() apiKey: ApiKey) {
    return this.agent.listActivity(await this.businessId(apiKey));
  }
}
