import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { UsernameLookupDto } from './dto/username-lookup.dto';
import { UsernameLookupService } from './username-lookup.service';

@ApiTags('Username Lookup')
@Controller('username-lookup')
@RequireUnscopedKey()
@RequireRole(ApiKeyRole.OPERATOR)
export class UsernameLookupController {
  constructor(private readonly usernameLookupService: UsernameLookupService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Check whether a username exists on the priority platforms (and optionally all other sites)',
  })
  @ApiResponse({ status: 200, description: 'One row per platform, Tier 1 first' })
  @ApiResponse({ status: 409, description: 'Another lookup is already running' })
  @ApiResponse({ status: 503, description: 'The checker (Python) is not installed on this server' })
  @ApiResponse({ status: 504, description: 'The lookup took too long and was stopped' })
  lookup(@Body() dto: UsernameLookupDto) {
    return this.usernameLookupService.lookup(dto.username, dto.scope ?? 'priority');
  }
}
