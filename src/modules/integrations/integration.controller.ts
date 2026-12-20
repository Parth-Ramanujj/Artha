import { Controller, Get, Post, Put, Delete, Body, Param, Query, HttpCode, BadRequestException } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { CurrentApiKey, OwnBusinessAdmin, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { withoutSecrets } from './config-secrets';
import { IntegrationService } from './integration.service';
import { CreateIntegrationDto, UpdateIntegrationDto, TestEmailDto } from './dto/integration.dto';

@ApiTags('integrations')
@Controller('integrations')
@RequireActiveBusiness()
export class IntegrationController {
  constructor(private readonly service: IntegrationService) {}

  private getBusinessId(apiKey: { businessId?: string }): string {
    return apiKey.businessId ?? '';
  }

  @Get('types')
  @ApiOperation({ summary: 'List available integration types' })
  getTypes() {
    return this.service.getAvailableTypes();
  }

  @Get()
  @ApiOperation({ summary: 'List configured integrations' })
  async findAll(@CurrentApiKey() apiKey: { businessId?: string }, @Query('type') type?: string) {
    return (await this.service.findAll(this.getBusinessId(apiKey), type)).map(withoutSecrets);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get integration details' })
  async findOne(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    return withoutSecrets(await this.service.findOne(id, this.getBusinessId(apiKey)));
  }

  @Post()
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Create integration' })
  @ApiResponse({ status: 201 })
  async create(@CurrentApiKey() apiKey: { businessId?: string }, @Body() dto: CreateIntegrationDto) {
    return withoutSecrets(await this.service.create(this.getBusinessId(apiKey), dto));
  }

  @Put(':id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Update integration' })
  async update(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Param('id') id: string,
    @Body() dto: UpdateIntegrationDto,
  ) {
    return withoutSecrets(await this.service.update(id, this.getBusinessId(apiKey), dto));
  }

  @Post(':id/test')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Test integration connectivity' })
  test(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    return this.service.testConnection(id, this.getBusinessId(apiKey));
  }

  @Post(':id/test-email')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Send a test email through an email integration' })
  testEmail(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string, @Body() body: TestEmailDto) {
    const to = (body?.to ?? '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw new BadRequestException('Enter a valid email address');
    return this.service.sendEmail(id, this.getBusinessId(apiKey), {
      to,
      subject: 'Test email from Artha',
      text: 'This is a test email. Your email integration is working.',
    });
  }

  @Post(':id/connect')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Connect integration' })
  async connect(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    return withoutSecrets(await this.service.connect(id, this.getBusinessId(apiKey)));
  }

  @Post(':id/disconnect')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Disconnect integration' })
  async disconnect(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    return withoutSecrets(await this.service.disconnect(id, this.getBusinessId(apiKey)));
  }

  @Delete(':id')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete integration' })
  async remove(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    await this.service.remove(id, this.getBusinessId(apiKey));
  }
}
