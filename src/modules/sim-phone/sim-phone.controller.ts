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
  Headers,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentApiKey, Public, RequireRole, RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { ApiKey, ApiKeyRole } from '../auth/entities/api-key.entity';
import { BusinessService } from '../business/business.service';
import {
  CallActionDto,
  CreatePairCodeDto,
  DialDto,
  ListSimCallsDto,
  ListSimMessagesDto,
  PairPhoneDto,
  RenamePhoneDto,
  SaveReplyDto,
  SendSimSmsDto,
  SimReportDto,
} from './dto/sim-phone.dto';
import { SimPhoneService } from './sim-phone.service';

/** Reads need OPERATOR too: the lists are people's numbers and the text sent to them. */
@ApiTags('sim-phone')
@Controller('sim-phone')
@RequireUnscopedKey()
@RequireRole(ApiKeyRole.OPERATOR)
export class SimPhoneController {
  constructor(
    private readonly service: SimPhoneService,
    private readonly businessService: BusinessService,
  ) {}

  private async businessId(apiKey?: ApiKey): Promise<string> {
    return apiKey?.businessId ?? (await this.businessService.getOrCreateDefaultBusiness()).id;
  }

  @Post('pair-codes')
  @ApiOperation({ summary: 'A code to pair one Android phone with; works once, for 10 minutes' })
  async createPairCode(@Body() dto: CreatePairCodeDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.service.createPairCode(await this.businessId(apiKey), dto.server, apiKey?.id ?? null);
  }

  @Public()
  @Post('device/lists')
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Called by the Android app with its token: saves an .xlsx or .csv as a call list' })
  uploadList(
    @Headers('authorization') authorization: string | undefined,
    @Body('name') name: unknown,
    @UploadedFile() file?: { buffer?: Buffer; originalname?: string },
  ) {
    if (!file?.buffer) throw new BadRequestException('Choose an .xlsx or .csv file');
    const token = /^Bearer (\S+)$/.exec(authorization ?? '')?.[1] ?? '';
    const listName = typeof name === 'string' ? name.slice(0, 150) : '';
    return this.service.uploadListFromPhone(token, listName, { buffer: file.buffer, originalname: file.originalname });
  }

  @Public()
  @Post('pair')
  @HttpCode(HttpStatus.OK)
  @Throttle({ medium: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Called by the Android app with the code; returns the token the phone logs in with, once' })
  pair(@Body() dto: PairPhoneDto) {
    return this.service.pair(dto);
  }

  @Patch('phones/:id')
  @ApiOperation({ summary: 'Rename a phone' })
  async renamePhone(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RenamePhoneDto,
    @CurrentApiKey() apiKey: ApiKey,
  ) {
    return this.service.renamePhone(await this.businessId(apiKey), id, dto.name);
  }

  @Delete('phones/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove a phone; it is logged out at once and its history stays' })
  async removePhone(@Param('id', ParseUUIDPipe) id: string, @CurrentApiKey() apiKey: ApiKey): Promise<void> {
    await this.service.removePhone(await this.businessId(apiKey), id);
  }

  @Get('live')
  @ApiOperation({ summary: 'The paired phones, whether they are connected, and the calls going on' })
  async live(@CurrentApiKey() apiKey: ApiKey) {
    return this.service.live(await this.businessId(apiKey));
  }

  @Post('calls')
  @ApiOperation({ summary: "Call a number with a phone's SIM; the talking happens on the phone" })
  async dial(@Body() dto: DialDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.service.dial(await this.businessId(apiKey), apiKey?.id ?? null, dto);
  }

  @Post('calls/:id/action')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Answer, reject, end, hold, mute, press keys or change where the sound goes' })
  async callAction(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CallActionDto,
    @CurrentApiKey() apiKey: ApiKey,
  ) {
    return this.service.callAction(await this.businessId(apiKey), id, dto.action, dto.value);
  }

  @Get('calls')
  @ApiOperation({ summary: 'Call history, newest first' })
  async listCalls(@Query() q: ListSimCallsDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.service.listCalls(await this.businessId(apiKey), q);
  }

  @Patch('calls/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Write down or correct what came of a call; a positive reply becomes a lead' })
  async saveReply(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveReplyDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.service.saveReply(await this.businessId(apiKey), id, dto);
  }

  @Get('report')
  @ApiOperation({ summary: 'How many calls, answers, positive replies and leads' })
  async report(@Query() q: SimReportDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.service.report(await this.businessId(apiKey), q.days);
  }

  @Post('sms')
  @ApiOperation({ summary: "Send one SMS with a phone's SIM" })
  async sendSms(@Body() dto: SendSimSmsDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.service.sendSms(await this.businessId(apiKey), apiKey?.id ?? null, dto);
  }

  @Get('sms')
  @ApiOperation({ summary: 'SMS sent through the phones, newest first' })
  async listMessages(@Query() q: ListSimMessagesDto, @CurrentApiKey() apiKey: ApiKey) {
    return this.service.listMessages(await this.businessId(apiKey), q);
  }
}
