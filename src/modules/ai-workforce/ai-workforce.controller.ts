import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { AiWorkforceService } from './ai-workforce.service';
import {
  AdminHireDto,
  BillingDto,
  CreatePartnerDto,
  EditHireDto,
  UpdatePartnerDto,
  WorkforceCatalogDto,
} from './ai-workforce.dto';

/** The super admin's side: price list, partners and every hire. Only the public catalog needs no key. */
@ApiTags('ai-workforce')
@Controller('ai-workforce')
export class AiWorkforceController {
  constructor(private readonly workforce: AiWorkforceService) {}

  @Get('public/catalog')
  @Public()
  @ApiOperation({ summary: 'Agent prices and plans (public, for the brochure). null = use the built-in defaults' })
  async getCatalog(): Promise<{ catalog: WorkforceCatalogDto | null }> {
    return { catalog: await this.workforce.savedCatalog() };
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
  @ApiOperation({ summary: 'Every agent hire, direct and by partners' })
  listHires() {
    return this.workforce.listHires(null);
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

  @Post('hires/:id/renew')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  renew(@Param('id', ParseUUIDPipe) id: string) {
    return this.workforce.renew(id, null);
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

  @Post('partners/:id/keys')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Issue another partner API key (e.g. when one leaked); shown once' })
  newPartnerKey(@Param('id', ParseUUIDPipe) id: string) {
    return this.workforce.newPartnerKey(id);
  }
}
