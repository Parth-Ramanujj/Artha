import { BadRequestException, Controller, Get, Post, Put, Delete, Body, Param, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { CurrentApiKey, OwnBusinessAdmin, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { withoutSecrets } from './config-secrets';
import { SyncService } from './sync.service';
import { CreateSyncConfigDto, UpdateSyncConfigDto } from './dto/sync-config.dto';

@ApiTags('sync')
@RequireUnscopedKey()
@Controller('sync')
@RequireActiveBusiness()
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  private getBusinessId(apiKey: { businessId?: string }): string {
    return apiKey.businessId ?? '';
  }

  @Get('providers')
  @ApiOperation({ summary: 'List supported sync providers' })
  getProviders() {
    return this.syncService.getSupportedProviders();
  }

  @Get()
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'List sync configurations' })
  async findAll(@CurrentApiKey() apiKey: { businessId?: string }, @Query('provider') provider?: string) {
    return (await this.syncService.findAll(this.getBusinessId(apiKey), provider)).map(withoutSecrets);
  }

  @Get(':id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Get sync config' })
  async findOne(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    return withoutSecrets(await this.syncService.findOne(id, this.getBusinessId(apiKey)));
  }

  @Post()
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Create sync config' })
  @ApiResponse({ status: 201 })
  async create(@CurrentApiKey() apiKey: { businessId?: string }, @Body() dto: CreateSyncConfigDto) {
    return withoutSecrets(await this.syncService.create(this.getBusinessId(apiKey), dto));
  }

  @Put(':id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Update sync config' })
  async update(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Param('id') id: string,
    @Body() dto: UpdateSyncConfigDto,
  ) {
    return withoutSecrets(await this.syncService.update(id, this.getBusinessId(apiKey), dto));
  }

  @Post(':id/trigger')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Trigger a manual sync' })
  trigger(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    return this.syncService.triggerSync(id, this.getBusinessId(apiKey));
  }

  @Get(':id/export')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Export synced records as CSV or JSON' })
  async export(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Param('id') id: string,
    @Query('format') format?: string,
    @Query('limit') limit?: string,
  ) {
    if (format !== undefined && format !== 'json' && format !== 'csv') {
      throw new BadRequestException('Invalid export format. Valid: json, csv');
    }
    const parsedLimit = limit !== undefined ? Number.parseInt(limit, 10) : undefined;
    return this.syncService.exportData(id, this.getBusinessId(apiKey), format || 'json', {
      limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
    });
  }

  @Delete(':id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete sync config' })
  async remove(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    await this.syncService.remove(id, this.getBusinessId(apiKey));
  }
}
