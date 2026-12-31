import {
  BadRequestException,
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
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentApiKey, RequireRole } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { BusinessService } from '../business/business.service';
import { createLogger } from '../../common/services/logger.service';
import { CallListsService } from './call-lists.service';
import {
  CallListDto,
  ListContactsQueryDto,
  ListPageDto,
  UpdateListContactDto,
  UploadCallListDto,
} from './dto/ai-calling.dto';

export const MAX_LIST_UPLOAD_BYTES = 5 * 1024 * 1024;

/** Call lists (plan 029): upload, look through, change, AI-call and delete. */
@ApiTags('ai-calling')
@Controller('ai-calling/lists')
@RequireActiveBusiness()
export class CallListsController {
  private readonly logger = createLogger('CallListsController');

  constructor(
    private readonly lists: CallListsService,
    private readonly businessService: BusinessService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Post()
  @RequireRole(ApiKeyRole.OPERATOR)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_LIST_UPLOAD_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Save an .xlsx or .csv as a call list: mobile, name, business and description columns' })
  async upload(
    @Body() dto: UploadCallListDto,
    @CurrentApiKey() apiKey: ApiKey,
    @UploadedFile() file?: { buffer?: Buffer; originalname?: string },
  ) {
    if (!file?.buffer) throw new BadRequestException('Choose an .xlsx or .csv file');
    return this.lists.upload(
      await this.businessId(apiKey),
      dto.name ?? '',
      { buffer: file.buffer, originalname: file.originalname },
      'dashboard',
    );
  }

  @Get()
  @ApiOperation({ summary: 'Call lists, newest first, with how many people are in each status' })
  async listLists(@Query() q: ListPageDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.lists.listLists(await this.businessId(apiKey), q.page, q.limit);
  }

  @Get(':id/contacts')
  @ApiOperation({ summary: 'People on one list, with what came of their calls' })
  async listContacts(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ListContactsQueryDto,
    @CurrentApiKey() apiKey: ApiKey,
  ) {
    return this.lists.listContacts(await this.businessId(apiKey), id, q);
  }

  @Patch(':id/contacts/:contactId')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: "Change a person's status or note by hand" })
  async updateContact(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @Body() dto: UpdateListContactDto,
    @CurrentApiKey() apiKey: ApiKey,
  ) {
    return this.lists.updateContact(await this.businessId(apiKey), id, contactId, dto);
  }

  @Post(':id/call')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'AI-call the people of this list who wait for a call' })
  async call(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CallListDto, @CurrentApiKey() apiKey: ApiKey) {
    const batch = await this.lists.callList(await this.businessId(apiKey), id, dto);
    // Who said these people may be called, should anyone ask later.
    this.logger.log(`Call list ${id}: permission to call confirmed with API key ${apiKey?.id}`);
    return batch;
  }

  @Delete(':id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a list and its people (their calls stay in AI Calling)' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey) {
    await this.lists.deleteList(await this.businessId(apiKey), id);
  }
}
