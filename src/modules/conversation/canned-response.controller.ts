import { Controller, Get, Post, Put, Delete, Body, Param, Query, HttpCode } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { CurrentApiKey, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import { CannedResponseService } from './canned-response.service';
import { CreateCannedResponseDto, UpdateCannedResponseDto } from './dto/canned-response.dto';

@ApiTags('canned-responses')
@Controller('canned-responses')
@RequireActiveBusiness()
export class CannedResponseController {
  constructor(
    private readonly service: CannedResponseService,
    private readonly businessService: BusinessService,
  ) {}

  private async getBusinessId(apiKey: { businessId?: string }): Promise<string> {
    return apiKey.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Get()
  @ApiOperation({ summary: 'List canned responses' })
  @ApiResponse({ status: 200, description: 'List of canned responses' })
  async findAll(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Query('category') category?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.service.findAll(await this.getBusinessId(apiKey), {
      category,
      search,
      limit: limit ? parseInt(limit, 10) : undefined,
      offset: offset ? parseInt(offset, 10) : undefined,
    });
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get canned response by ID' })
  async findOne(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    return this.service.findOne(id, await this.getBusinessId(apiKey));
  }

  @Post()
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Create canned response' })
  @ApiResponse({ status: 201, description: 'Created' })
  async create(@CurrentApiKey() apiKey: { businessId?: string; id?: string }, @Body() dto: CreateCannedResponseDto) {
    return this.service.create(await this.getBusinessId(apiKey), dto, apiKey.id);
  }

  @Put(':id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Update canned response' })
  async update(
    @CurrentApiKey() apiKey: { businessId?: string },
    @Param('id') id: string,
    @Body() dto: UpdateCannedResponseDto,
  ) {
    return this.service.update(id, await this.getBusinessId(apiKey), dto);
  }

  @Delete(':id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete canned response' })
  async remove(@CurrentApiKey() apiKey: { businessId?: string }, @Param('id') id: string) {
    await this.service.remove(id, await this.getBusinessId(apiKey));
  }
}
