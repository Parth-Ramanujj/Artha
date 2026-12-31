import { BadRequestException, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { DbSwitchService } from './db-switch.service';
import type { DbSwitchStatus } from './db-switch.service';

@ApiTags('infrastructure')
@RequireUnscopedKey()
@Controller('infra/db-switch')
export class DbSwitchController {
  constructor(private readonly dbSwitch: DbSwitchService) {}

  @Get()
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Render → Supabase database switch status' })
  status(): DbSwitchStatus {
    return this.dbSwitch.status();
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Copy data to Supabase now and restart onto it' })
  async switchNow(): Promise<{ message: string }> {
    try {
      await this.dbSwitch.switchNow();
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Switch failed');
    }
    return { message: 'Data copied to Supabase. Server is restarting on Supabase…' };
  }
}
