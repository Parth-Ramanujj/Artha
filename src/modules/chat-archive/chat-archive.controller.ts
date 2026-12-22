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
import { CurrentApiKey, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { RequireActiveBusiness } from '../auth/guards/business-scope.guard';
import { BusinessService } from '../business/business.service';
import { ChatArchiveService } from './chat-archive.service';
import { ArchiveMessagesDto, ListChatArchivesDto, UpdateChatArchiveDto } from './dto/chat-archive.dto';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

@ApiTags('chat-archives')
@Controller('chat-archives')
@RequireActiveBusiness()
@RequireUnscopedKey()
export class ChatArchiveController {
  constructor(
    private readonly service: ChatArchiveService,
    private readonly businessService: BusinessService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Post()
  @RequireRole(ApiKeyRole.OPERATOR)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_UPLOAD_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Import an exported WhatsApp chat (.txt or .zip)' })
  async importFile(
    @CurrentApiKey() apiKey: ApiKey | undefined,
    @UploadedFile() file?: { buffer?: Buffer; originalname?: string },
  ) {
    if (!file?.buffer) throw new BadRequestException('Choose the .txt or .zip file');
    return this.service.importFile(await this.businessId(apiKey), {
      buffer: file.buffer,
      originalname: file.originalname ?? 'chat.txt',
    });
  }

  @Get()
  @ApiOperation({ summary: 'List imported old chats' })
  async list(@CurrentApiKey() apiKey: ApiKey | undefined, @Query() q: ListChatArchivesDto) {
    return this.service.list(await this.businessId(apiKey), q);
  }

  @Get(':id/messages')
  @ApiOperation({ summary: 'Read messages of an imported old chat (paged)' })
  async messages(
    @CurrentApiKey() apiKey: ApiKey | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ArchiveMessagesDto,
  ) {
    return this.service.messages(await this.businessId(apiKey), id, q);
  }

  @Patch(':id')
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Set who you are ("I am") or the contact phone number on an old chat' })
  async update(
    @CurrentApiKey() apiKey: ApiKey | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateChatArchiveDto,
  ) {
    return this.service.update(await this.businessId(apiKey), id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequireRole(ApiKeyRole.OPERATOR)
  @ApiOperation({ summary: 'Delete an imported old chat and all its messages' })
  async remove(@CurrentApiKey() apiKey: ApiKey | undefined, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.service.remove(await this.businessId(apiKey), id);
  }
}
