import { Body, Controller, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuditService } from '../audit/audit.service';
import { AuditAction } from '../audit/entities/audit-log.entity';
import { CurrentApiKey, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { StartTrialDto } from './trial.dto';
import { TrialService } from './trial.service';

@ApiTags('auth')
@Controller('trials')
export class TrialController {
  constructor(
    private readonly trials: TrialService,
    private readonly audit: AuditService,
  ) {}

  @Post()
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({
    summary:
      'Give one person a trial: an API key for the chosen pages only, in a new empty workspace. Returned once. The workspace closes when the trial ends and is erased a week later unless it is kept',
  })
  async start(@Body() dto: StartTrialDto, @Req() req: Request, @CurrentApiKey() actor?: ApiKey) {
    const { apiKey, rawKey, workspace } = await this.trials.start(dto);
    await this.audit.logInfo(AuditAction.API_KEY_CREATED, {
      apiKey: actor,
      ipAddress: (req as Request & { clientIp?: string }).clientIp,
      method: req.method,
      path: req.path,
      metadata: {
        targetKeyId: apiKey.id,
        targetKeyName: apiKey.name,
        role: apiKey.role,
        trialBusinessId: workspace.id,
      },
    });
    return { id: apiKey.id, apiKey: rawKey, expiresAt: apiKey.expiresAt, workspace: workspace.name };
  }
}
