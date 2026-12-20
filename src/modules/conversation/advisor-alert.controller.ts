import { Controller, Get, Post, Delete, Body, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { CurrentApiKey, OwnBusinessAdmin, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { NotificationType } from './entities/notification.entity';
import { AdvisorAlertService } from './advisor-alert.service';
import { IsString, IsOptional } from 'class-validator';

class RegisterAdvisorDto {
  @IsString()
  sessionId: string;

  @IsString()
  advisorChatId: string;

  @IsOptional()
  @IsString()
  advisorName?: string;
}

// Every advisor gets the alerts of all numbers, so a key limited to some numbers stays out.
@ApiTags('advisor-alerts')
@RequireUnscopedKey()
@Controller('advisor-alerts')
@RequireActiveBusiness()
export class AdvisorAlertController {
  constructor(
    private readonly alertService: AdvisorAlertService,
    private readonly businessService: BusinessService,
  ) {}

  private getBusinessId(apiKey: { businessId?: string | null }): string {
    return apiKey.businessId ?? '';
  }

  @Get()
  @ApiOperation({ summary: 'List registered advisors for alerts' })
  getAdvisors(@CurrentApiKey() apiKey: { businessId?: string }) {
    return this.alertService.getAdvisors(this.getBusinessId(apiKey));
  }

  @Post()
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Register an advisor for live WhatsApp alerts' })
  async register(@CurrentApiKey() apiKey: ApiKey, @Body() dto: RegisterAdvisorDto) {
    await this.businessService.assertSessionUsable(apiKey, dto.sessionId);
    await this.alertService.registerAdvisor(this.getBusinessId(apiKey), dto);
    return { success: true };
  }

  @Delete()
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @HttpCode(204)
  @ApiOperation({ summary: 'Unregister an advisor from alerts' })
  async unregister(@CurrentApiKey() apiKey: { businessId?: string }, @Query('advisorChatId') advisorChatId: string) {
    await this.alertService.unregisterAdvisor(this.getBusinessId(apiKey), advisorChatId);
  }

  @Post('test')
  @RequireRole(ApiKeyRole.ADMIN)
  @OwnBusinessAdmin()
  @ApiOperation({ summary: 'Send a test alert to all registered advisors' })
  async testAlert(@CurrentApiKey() apiKey: { businessId?: string }) {
    const businessId = this.getBusinessId(apiKey);
    await this.alertService.sendAlert(
      businessId,
      NotificationType.SYSTEM,
      'Test Alert',
      'This is a test alert from the Artha system.',
    );
    const advisors = await this.alertService.getAdvisors(businessId);
    return { success: true, advisorCount: advisors.length };
  }
}
