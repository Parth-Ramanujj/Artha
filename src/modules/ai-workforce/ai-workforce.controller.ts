import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Public, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKeyRole } from '../auth/entities/api-key.entity';
import { AiWorkforceSetting } from './ai-workforce-setting.entity';
import { WorkforceCatalogDto } from './ai-workforce.dto';

const CATALOG_KEY = 'catalog';

@ApiTags('ai-workforce')
@Controller('ai-workforce')
export class AiWorkforceController {
  constructor(
    @InjectRepository(AiWorkforceSetting, 'data') private readonly settings: Repository<AiWorkforceSetting>,
  ) {}

  @Get('public/catalog')
  @Public()
  @ApiOperation({ summary: 'Agent prices and plans (public, for the brochure). null = use the built-in defaults' })
  async getCatalog(): Promise<{ catalog: WorkforceCatalogDto | null }> {
    const row = await this.settings.findOne({ where: { key: CATALOG_KEY } });
    return { catalog: row ? (JSON.parse(row.value) as WorkforceCatalogDto) : null };
  }

  @Put('catalog')
  @RequireRole(ApiKeyRole.ADMIN)
  @RequireUnscopedKey()
  @ApiOperation({ summary: 'Save agent prices and plans (super admin only)' })
  async saveCatalog(@Body() dto: WorkforceCatalogDto): Promise<WorkforceCatalogDto> {
    await this.settings.save({ key: CATALOG_KEY, value: JSON.stringify(dto) });
    return dto;
  }
}
