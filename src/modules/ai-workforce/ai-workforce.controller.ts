import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { AiWorkforceService } from './ai-workforce.service';
import { WorkforceInsightsService } from './workforce-insights.service';
import { AuditSeverity } from '../audit/entities/audit-log.entity';
import {
  ActivityQueryDto,
  AdminHireDto,
  AdminHireQueryDto,
  BillingDto,
  CreatePartnerDto,
  CustomerQueryDto,
  EditHireDto,
  OverviewQueryDto,
  PageQueryDto,
  RenewDto,
  UpdatePartnerDto,
  WorkforceCatalogDto,
} from './ai-workforce.dto';

/** The super admin's side: price list, partners and every hire. Only the public catalog needs no key. */
@ApiTags('ai-workforce')
@Controller('ai-workforce')
export class AiWorkforceController {
  constructor(
    private readonly workforce: AiWorkforceService,
    private readonly insights: WorkforceInsightsService,
  ) {}

  private partner(id: string) {
    return this.workforce.getPartner(id);
  }

  @Get('public/catalog')
  @Public()
  @ApiOperation({
    summary:
      'Agent prices and plans (public). `effective` = the prices in force; `catalog` = the saved list, or null while the built-in defaults apply',
  })
  async getCatalog(): Promise<{ catalog: WorkforceCatalogDto | null; effective: WorkforceCatalogDto }> {
    const saved = await this.workforce.savedCatalog();
    return { catalog: saved, effective: saved ?? (await this.workforce.catalog()) };
  }

  @Put('catalog')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Save agent prices and plans (super admin only)' })
  saveCatalog(@Body() dto: WorkforceCatalogDto): Promise<WorkforceCatalogDto> {
    return this.workforce.saveCatalog(dto);
  }

  @Get('billing')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Is pricing on? Off = test mode: partner hires and renewals are free' })
  async getBilling() {
    return { enabled: await this.workforce.billingEnabled() };
  }

  @Put('billing')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Switch pricing on or off for every partner, effective at once' })
  setBilling(@Body() dto: BillingDto) {
    return this.workforce.setBilling(dto.enabled);
  }

  // ── hires ──

  @Get('hires')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({
    summary:
      'Agent hires, paged: { items, total }. Filter by partnerId ("direct" = yours), status, agentId, customerId, q',
  })
  listHires(@Query() q: AdminHireQueryDto) {
    const partnerId = q.partnerId === 'direct' ? null : q.partnerId;
    return this.insights.queryHires({
      ...q,
      partnerId,
      updatedSince: q.updatedSince ? new Date(q.updatedSince) : undefined,
    });
  }

  @Get('hires/:id/usage')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  hireUsage(@Param('id', ParseUUIDPipe) id: string) {
    return this.insights.usage(id, null);
  }

  @Post('hires')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Hire an agent for a workspace; returns its API key once' })
  hire(@Body() dto: AdminHireDto) {
    return this.workforce.hire({ ...dto, customerBusinessId: dto.customerId }, null);
  }

  @Put('hires/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Change a hire’s recorded price or end date' })
  editHire(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EditHireDto) {
    return this.workforce.editHire(id, dto);
  }

  @Post('hires/:id/key')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Replace the API key of a running hire (lost or leaked); the old key stops working' })
  newHireKey(@Param('id', ParseUUIDPipe) id: string) {
    return this.workforce.newHireKey(id, null);
  }

  @Post('hires/:id/renew')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  renew(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RenewDto) {
    return this.workforce.renew(id, null, dto?.days);
  }

  @Post('hires/:id/stop')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  stop(@Param('id', ParseUUIDPipe) id: string) {
    return this.workforce.stop(id, null);
  }

  // ── partners ──

  @Get('partners')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Partners with wallet balance, customers and active hires' })
  listPartners() {
    return this.workforce.listPartners();
  }

  @Post('partners')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Create a partner (reseller) and its partner API key, shown once' })
  createPartner(@Body() dto: CreatePartnerDto) {
    return this.workforce.createPartner(dto);
  }

  @Put('partners/:id')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Change a partner’s limits, discount, prices, agents or pause it — takes effect at once' })
  updatePartner(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePartnerDto) {
    return this.workforce.updatePartner(id, dto);
  }

  @Get('partners/:id/overview')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'A partner at a glance: customers, hires, money, API calls and errors for the period' })
  overview(@Param('id', ParseUUIDPipe) id: string, @Query() q: OverviewQueryDto) {
    return this.insights.overview(id, q.period ?? '30d');
  }

  @Get('partners/:id/activity')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: "A partner's API activity: its keys and every agent key it hired (changes and errors)" })
  async activity(@Param('id', ParseUUIDPipe) id: string, @Query() q: ActivityQueryDto) {
    return this.insights.activity(await this.partner(id), {
      ...q,
      severity: q.severity as AuditSeverity | undefined,
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(q.to) : undefined,
    });
  }

  @Get('partners/:id/ledger')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: "A partner's wallet history" })
  async ledger(@Param('id', ParseUUIDPipe) id: string, @Query() q: PageQueryDto) {
    return this.insights.ledger(await this.partner(id), {
      ...q,
      from: q.from ? new Date(q.from) : undefined,
      to: q.to ? new Date(q.to) : undefined,
    });
  }

  @Get('partners/:id/customers')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  async partnerCustomers(@Param('id', ParseUUIDPipe) id: string, @Query() q: CustomerQueryDto) {
    return this.insights.listCustomers(await this.partner(id), q);
  }

  @Post('partners/:id/keys')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({
    summary: 'Replace the partner API key (e.g. when it leaked): the old keys stop working at once; shown once',
  })
  newPartnerKey(@Param('id', ParseUUIDPipe) id: string) {
    return this.workforce.newPartnerKey(id);
  }
}
