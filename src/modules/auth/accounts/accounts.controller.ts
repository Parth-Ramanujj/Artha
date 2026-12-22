import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { CurrentApiKey, Public, RequireRole, RequireUnscopedKey } from '../decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../entities/api-key.entity';
import { resolveClientIp } from '../../../common/utils/ip';
import { AccountsService } from './accounts.service';
import { ChangePasswordDto, CreateAccountDto, LoginDto, SetPasswordDto, UpdateAccountDto } from './account.dto';

/**
 * Login accounts. The super admin creates them and hands out the login ID and password; there is no
 * self sign-up. Login returns a short-lived API key that the dashboard uses like any other key.
 */
@ApiTags('accounts')
@Controller('accounts')
@RequireUnscopedKey()
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly config: ConfigService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  // Per address: on top of the lock after 5 wrong passwords per account.
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Log in with a login ID and password; returns a session API key (12 hours)' })
  login(@Body() dto: LoginDto, @Req() req: Request) {
    const ip = resolveClientIp(req, this.config.get<string[]>('security.trustedProxies') ?? []);
    return this.accounts.login(dto.loginId, dto.password, ip);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'End the current login session' })
  async logout(@CurrentApiKey() key: ApiKey): Promise<void> {
    await this.accounts.logout(key);
  }

  @Get('me')
  @ApiOperation({ summary: 'The account of the current login session' })
  me(@CurrentApiKey() key: ApiKey) {
    return this.accounts.me(key);
  }

  @Post('me/password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Change your own password; other sessions are logged out' })
  async changePassword(@CurrentApiKey() key: ApiKey, @Body() dto: ChangePasswordDto): Promise<void> {
    await this.accounts.changeOwnPassword(key, dto.currentPassword, dto.newPassword);
  }

  @Get()
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'List login accounts, optionally of one business (super admin)' })
  list(@Query('businessId', new ParseUUIDPipe({ optional: true })) businessId?: string) {
    return this.accounts.list(businessId);
  }

  @Post()
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Create a login account (super admin)' })
  create(@Body() dto: CreateAccountDto) {
    return this.accounts.create(dto);
  }

  @Patch(':id')
  @RequireRole(ApiKeyRole.ADMIN)
  @ApiOperation({ summary: 'Rename, change role or features, or disable an account (super admin)' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAccountDto) {
    return this.accounts.update(id, dto);
  }

  @Post(':id/password')
  @RequireRole(ApiKeyRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Set a new password and unlock the account (super admin)' })
  async setPassword(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetPasswordDto): Promise<void> {
    await this.accounts.setPassword(id, dto.password);
  }

  @Delete(':id')
  @RequireRole(ApiKeyRole.ADMIN)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an account and end its sessions (super admin)' })
  async remove(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.accounts.remove(id);
  }
}
