import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { serverOriginFor } from '../integrations/google/google.controller';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentApiKey, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { AiWorkforceService } from './ai-workforce.service';
import {
  ActivityQueryDto,
  AgentSwitchDto,
  ConnectCloudWhatsappDto,
  ConnectBrevoMailboxDto,
  ConnectMailboxDto,
  ConnectServiceDto,
  WhatsappAssistantDto,
  CreateCustomerDto,
  CustomerQueryDto,
  HireDto,
  HireQueryDto,
  PageQueryDto,
  PartnerRenewDto,
  HireLimitsDto,
  SearchNowDto,
  UpdatePipelineDto,
} from './ai-workforce.dto';
import { WorkforceInsightsService } from './workforce-insights.service';
import { WorkforcePipelineService } from './workforce-pipeline.service';
import { UpdateSalesAgentConfigDto } from '../sales-agent/dto/sales-agent.dto';
import { AuditSeverity } from '../audit/entities/audit-log.entity';

const date = (v?: string) => (v ? new Date(v) : undefined);

/**
 * The partner (reseller) API. A partner key creates the partner's own customers and hires agents for
 * them; each hire is paid from the partner's wallet and returns that customer's agent API key.
 * Partners only ever see their own customers and hires.
 */
@ApiTags('ai-workforce-partner')
@Controller('ai-workforce/partner')
@RequireRole(ApiKeyRole.OPERATOR)
@RequireActiveBusiness()
export class PartnerController {
  constructor(
    private readonly workforce: AiWorkforceService,
    private readonly insights: WorkforceInsightsService,
    private readonly pipeline: WorkforcePipelineService,
  ) {}

  @Get('me')
  @ApiOperation({ summary: 'Your account: wallet balance, customer limit and your price per agent and plan' })
  async me(@CurrentApiKey() key?: ApiKey) {
    return this.workforce.partnerOverview(await this.workforce.partnerForKey(key));
  }

  @Get('customers')
  @ApiOperation({ summary: 'Your customers; ?externalId= finds one by your own id' })
  async customers(@Query() q: CustomerQueryDto, @CurrentApiKey() key?: ApiKey) {
    return this.insights.listCustomers(await this.workforce.partnerForKey(key), q);
  }

  @Post('customers')
  @ApiOperation({ summary: 'Add a customer (counts toward your customer limit)' })
  async createCustomer(@Body() dto: CreateCustomerDto, @CurrentApiKey() key?: ApiKey) {
    return this.workforce.createCustomer(await this.workforce.partnerForKey(key), dto);
  }

  @Delete('customers/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a customer and its data for good (frees its place in your limit); 409 while an agent runs for it',
  })
  async deleteCustomer(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    await this.insights.deleteCustomer(await this.workforce.partnerForKey(key), id);
  }

  @Get('hires')
  @ApiOperation({
    summary:
      'Your hires, newest first, paged: { items, total }. Filter by status, agentId, customerId, q, updatedSince',
  })
  async hires(@Query() q: HireQueryDto, @CurrentApiKey() key?: ApiKey) {
    const partner = await this.workforce.partnerForKey(key);
    return this.insights.queryHires({ ...q, partnerId: partner.id, updatedSince: date(q.updatedSince) });
  }

  @Get('hires/:id/usage')
  @ApiOperation({
    summary: 'Usage next to the plan limits: AI replies, posts and call minutes this cycle, leads today and this cycle',
  })
  async usage(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.insights.usage(id, await this.workforce.partnerForKey(key));
  }

  @Get('customers/:id/sales-config')
  @ApiOperation({ summary: 'The sales agent (Arjun) settings of one of your customers' })
  async salesConfig(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.insights.salesConfig(await this.workforce.partnerForKey(key), id);
  }

  @Put('customers/:id/sales-config')
  @ApiOperation({ summary: 'Set up the sales agent for a customer that has it hired (managed setup)' })
  async updateSalesConfig(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSalesAgentConfigDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.insights.updateSalesConfig(await this.workforce.partnerForKey(key), id, dto);
  }

  @Get('customers/:id/whatsapp')
  @ApiOperation({
    summary: "The customer's WhatsApp numbers with status, and the QR code while one waits to be scanned",
  })
  async whatsapp(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.insights.whatsapp(await this.workforce.partnerForKey(key), id);
  }

  @Post('customers/:id/whatsapp')
  @ApiOperation({
    summary: "Connect the customer's WhatsApp (reuses its number if it has one); then poll GET for the QR",
  })
  async connectWhatsapp(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.insights.connectWhatsapp(await this.workforce.partnerForKey(key), id);
  }

  @Post('customers/:id/whatsapp/cloud')
  @ApiOperation({
    summary: "Connect the customer's number on the official WhatsApp Cloud API; Meta checks the token first",
  })
  async connectCloudWhatsapp(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConnectCloudWhatsappDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.insights.connectCloudWhatsapp(await this.workforce.partnerForKey(key), id, dto);
  }

  @Get('customers/:id/whatsapp-assistant')
  @ApiOperation({ summary: "Saarthi on her own: is AI answering the customer's WhatsApp chats, and how" })
  async whatsappAssistant(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.insights.whatsappAssistant(await this.workforce.partnerForKey(key), id);
  }

  @Put('customers/:id/whatsapp-assistant')
  @ApiOperation({ summary: "Switch the AI replies on the customer's WhatsApp on or off (needs Saarthi or the team)" })
  async updateWhatsappAssistant(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WhatsappAssistantDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.insights.updateWhatsappAssistant(await this.workforce.partnerForKey(key), id, dto);
  }

  @Post('customers/:id/mailbox')
  @ApiOperation({
    summary: "Connect the customer's own mailbox (SMTP) for the sales agent's emails; the login is tested first",
  })
  async connectMailbox(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConnectMailboxDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.insights.connectMailbox(await this.workforce.partnerForKey(key), id, dto);
  }

  @Post('customers/:id/mailbox/brevo')
  @ApiOperation({
    summary: "Send the customer's sales emails through the partner's Brevo account (HTTPS); the key is tested first",
  })
  async connectBrevoMailbox(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConnectBrevoMailboxDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.insights.connectBrevoMailbox(await this.workforce.partnerForKey(key), id, dto);
  }

  @Post('customers/:id/connect')
  @ApiOperation({
    summary:
      'Sign-in link for the customer: google_business (Kirti) or youtube / instagram / linkedin (Mira); ends on a "connected" page',
  })
  async connect(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConnectServiceDto,
    @Req() req: Request,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.insights.connectLink(await this.workforce.partnerForKey(key), id, dto.service, serverOriginFor(req));
  }

  @Get('customers/:id/connections')
  @ApiOperation({ summary: "The customer's Google connections and social accounts (never the tokens)" })
  async connections(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.insights.connections(await this.workforce.partnerForKey(key), id);
  }

  @Get('customers/:id/pipeline')
  @ApiOperation({
    summary: "A customer's lead autopilot in one picture: each agent, the funnel, rated leads, today and alerts",
  })
  async pipelineOverview(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.pipeline.partnerOverview(await this.workforce.partnerForKey(key), id);
  }

  @Put('customers/:id/pipeline')
  @ApiOperation({ summary: 'Switch the lead autopilot on or off and set what it looks for and when it follows up' })
  async updatePipeline(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePipelineDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.pipeline.partnerUpdateSettings(await this.workforce.partnerForKey(key), id, dto);
  }

  @Put('customers/:id/pipeline/agents/:agent')
  @ApiOperation({
    summary: 'Switch one agent on or off (sales, whatsapp, email, calling, crm); the others keep working',
  })
  async switchPipelineAgent(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('agent') agent: string,
    @Body() dto: AgentSwitchDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.pipeline.partnerSetAgent(await this.workforce.partnerForKey(key), id, agent, dto.on);
  }

  @Post('customers/:id/pipeline/search')
  @ApiOperation({ summary: "Start the sales agent's lead search now, outside the daily autopilot turn" })
  async searchPipelineNow(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SearchNowDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.pipeline.partnerSearchNow(await this.workforce.partnerForKey(key), id, dto);
  }

  @Post('customers/:id/pipeline/leads/:leadId/stop')
  @ApiOperation({ summary: 'Stop one lead on every channel (messages, its queued call, its deal)' })
  async stopPipelineLead(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.pipeline.partnerStopLead(await this.workforce.partnerForKey(key), id, leadId);
  }

  @Get('activity')
  @ApiOperation({ summary: 'Your API activity log (your keys and every agent key you hired): changes and errors' })
  async activity(@Query() q: ActivityQueryDto, @CurrentApiKey() key?: ApiKey) {
    return this.insights.activity(await this.workforce.partnerForKey(key), {
      ...q,
      severity: q.severity as AuditSeverity | undefined,
      from: date(q.from),
      to: date(q.to),
    });
  }

  @Get('ledger')
  @ApiOperation({ summary: 'Your wallet history: top-ups, hire charges and refunds' })
  async ledger(@Query() q: PageQueryDto, @CurrentApiKey() key?: ApiKey) {
    return this.insights.ledger(await this.workforce.partnerForKey(key), { ...q, from: date(q.from), to: date(q.to) });
  }

  @Post('hires')
  @ApiOperation({
    summary:
      'Hire an agent for one of your customers. Charged to your wallet; returns the customer’s agent API key once',
  })
  async hire(@Body() dto: HireDto, @CurrentApiKey() key?: ApiKey) {
    const partner = await this.workforce.partnerForKey(key);
    return this.workforce.hire(
      {
        customerBusinessId: dto.customerId,
        agentId: dto.agentId,
        days: dto.days,
        requestId: dto.requestId,
        source: dto.source,
        limits: dto.limits,
      },
      partner,
    );
  }

  @Post('hires/:id/renew')
  @ApiOperation({ summary: 'Extend a hire by its own length, or by { days }; charged to your wallet' })
  async renew(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PartnerRenewDto, @CurrentApiKey() key?: ApiKey) {
    return this.workforce.renew(id, await this.workforce.partnerForKey(key), dto?.days, dto?.requestId);
  }

  @Put('hires/:id/limits')
  @ApiOperation({
    summary:
      'Set your own limits for a hire (AI replies, posts, leads a day, leads and call minutes a cycle); at a limit, AI replies go to the team, posts wait or answer 403, lead searches stop and calls wait',
  })
  async setHireLimits(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: HireLimitsDto,
    @CurrentApiKey() key?: ApiKey,
  ) {
    return this.workforce.setHireLimits(id, await this.workforce.partnerForKey(key), dto.limits ?? null);
  }

  @Post('hires/:id/key')
  @ApiOperation({ summary: 'A new API key for a running hire (lost or leaked); the old key stops working' })
  async newHireKey(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.workforce.newHireKey(id, await this.workforce.partnerForKey(key));
  }

  @Post('hires/:id/stop')
  @ApiOperation({ summary: 'Stop a hire now: its API key stops working for good (no refund)' })
  async stop(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() key?: ApiKey) {
    return this.workforce.stop(id, await this.workforce.partnerForKey(key));
  }
}
