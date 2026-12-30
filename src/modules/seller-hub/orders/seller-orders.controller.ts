import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation } from '@nestjs/swagger';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import { ROLE_AREAS } from '../team/seller-roles';
import { guessOrderColumns, guessSettlementColumns, readSellerFile, type Columns } from './order-file';
import { SellerOrderDocumentsService } from './seller-order-documents.service';
import {
  DocumentsDto,
  ImportOrdersDto,
  ImportSettlementsDto,
  ListOrdersDto,
  ListSettlementsDto,
  ReturnDto,
  ReturnsQueryDto,
  SaleDto,
  SaveBuyerDto,
  SetStatusDto,
} from './seller-orders.dto';
import { SellerOrdersService } from './seller-orders.service';
import { SellerSettlementsService } from './seller-settlements.service';

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const FileUpload = () => UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES } }));

type Upload = { buffer?: Buffer; originalname?: string };
function opened(file?: Upload) {
  if (!file?.buffer) throw new BadRequestException('Choose an .xlsx or .csv file');
  return { name: file.originalname ?? '', data: file.buffer };
}

async function preview(upload: Upload | undefined, guess: (headings: string[]) => Columns<string>) {
  const { name, data } = opened(upload);
  const file = await readSellerFile(name, data, guess);
  return {
    headings: file.headings,
    columns: guess(file.headings),
    rows: file.rows.slice(0, 5),
    rowCount: file.rows.length,
  };
}

/** Warehouse staff see orders, but not what they cost and earn. */
const seesMoney = (seller: SellerContext) => ROLE_AREAS[seller.role].includes('payments');

@Controller('seller-hub/orders')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerOrdersController {
  constructor(
    private readonly ordersService: SellerOrdersService,
    private readonly documentsService: SellerOrderDocumentsService,
    private readonly settlementsService: SellerSettlementsService,
  ) {}

  @Get()
  @SellerRoute('orders')
  @ApiOperation({ summary: 'List orders, newest first, with how many there are by status and by time left' })
  async list(@Seller() seller: SellerContext, @Query() query: ListOrdersDto) {
    return this.ordersService.list(seller.businessId, query, seesMoney(seller));
  }

  @Post()
  @SellerRoute('orders')
  @ApiOperation({ summary: 'Write down a sale made outside the marketplaces; it takes stock like any order' })
  async sell(@Seller() seller: SellerContext, @Body() dto: SaleDto) {
    return this.ordersService.sell(seller.businessId, dto, seesMoney(seller));
  }

  @Post('import/preview')
  @SellerRoute('orders')
  @HttpCode(200)
  @FileUpload()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Read the headings of an order file, guess its columns and show the first 5 rows' })
  async previewOrders(@UploadedFile() file?: Upload) {
    return preview(file, guessOrderColumns);
  }

  @Post('import')
  @SellerRoute('orders')
  @HttpCode(200)
  @FileUpload()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Add the orders of a file (at most 20,000 rows). Known orders only move forward; bad rows are reported',
  })
  async importOrders(@Seller() seller: SellerContext, @Body() dto: ImportOrdersDto, @UploadedFile() file?: Upload) {
    return this.ordersService.importFile(seller.businessId, dto.platformId, opened(file), dto.columns, dto.takeStock);
  }

  @Post('status')
  @SellerRoute('orders')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move orders forward; shipped needs a tracking number. Each order gets its own answer' })
  async setStatus(@Seller() seller: SellerContext, @Body() dto: SetStatusDto) {
    return this.ordersService.setStatus(seller.businessId, dto);
  }

  @Post('documents')
  @SellerRoute('orders')
  @HttpCode(200)
  @ApiOperation({
    summary: 'The checked data of invoices, labels or the courier list; an invoice gets its number here, once',
  })
  async documents(@Seller() seller: SellerContext, @Body() dto: DocumentsDto) {
    return this.documentsService.print(seller.businessId, dto.ids, dto.kind);
  }

  @Get('returns')
  @SellerRoute('orders')
  @ApiOperation({ summary: 'How many orders came back, why, and of which SKU and marketplace' })
  async returns(@Seller() seller: SellerContext, @Query() query: ReturnsQueryDto) {
    return this.ordersService.returns(seller.businessId, query.days ?? 30);
  }

  @Get('settlements')
  @SellerRoute('payments')
  @ApiOperation({ summary: 'What the marketplaces paid for each order, next to what they should have paid' })
  async settlements(@Seller() seller: SellerContext, @Query() query: ListSettlementsDto) {
    return this.settlementsService.list(seller.businessId, query);
  }

  @Post('settlements/import/preview')
  @SellerRoute('payments')
  @HttpCode(200)
  @FileUpload()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Read the headings of a payment file, guess its columns and show the first 5 rows' })
  async previewSettlements(@UploadedFile() file?: Upload) {
    return preview(file, guessSettlementColumns);
  }

  @Post('settlements/import')
  @SellerRoute('payments')
  @HttpCode(200)
  @FileUpload()
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Add the payments of a file to their orders; the same file again changes nothing' })
  async importSettlements(
    @Seller() seller: SellerContext,
    @Body() dto: ImportSettlementsDto,
    @UploadedFile() file?: Upload,
  ) {
    return this.settlementsService.import(seller.businessId, dto.platformId, opened(file), dto.columns);
  }

  @Get(':id')
  @SellerRoute('orders')
  @ApiOperation({ summary: 'One order' })
  async one(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.ordersService.one(seller.businessId, id, seesMoney(seller));
  }

  @Put(':id/buyer')
  @SellerRoute('orders')
  @ApiOperation({ summary: "Fill in the buyer's name, state and PIN code, until the order has an invoice" })
  async saveBuyer(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveBuyerDto) {
    return this.ordersService.saveBuyer(seller.businessId, id, dto, seesMoney(seller));
  }

  @Post(':id/cancel')
  @SellerRoute('orders')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel an order that has not left; its pieces go back to the stock' })
  async cancel(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.ordersService.cancel(seller.businessId, id, seesMoney(seller));
  }

  @Post(':id/return')
  @SellerRoute('orders')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Record a return or an RTO of a whole order, once; pieces in good condition go back to the stock',
  })
  async recordReturn(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReturnDto) {
    return this.ordersService.recordReturn(seller.businessId, id, dto, seesMoney(seller));
  }
}
