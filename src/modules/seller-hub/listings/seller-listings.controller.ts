import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { serverOriginFor } from '../../integrations/google/google.controller';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import {
  FileQueryDto,
  ListingFileQueryDto,
  MatrixQueryDto,
  PreviewQueryDto,
  SaveListingDto,
  SaveMappingDto,
  SaveStatusDto,
} from './listings.dto';
import { SellerListingsService, type SellerFile } from './seller-listings.service';
import { SellerMappingsService } from './seller-mappings.service';

const FILE = FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } });

interface Upload {
  buffer?: Buffer;
  originalname?: string;
}

function read(file?: Upload): { name: string; buffer: Buffer } {
  if (!file?.buffer) throw new BadRequestException('Choose a file');
  return { name: file.originalname ?? '', buffer: file.buffer };
}

function send(res: Response, { buffer, name, mimeType }: SellerFile): StreamableFile {
  res.set({
    'Content-Type': mimeType,
    'Content-Disposition': `attachment; filename="${name}"`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  return new StreamableFile(buffer);
}

/** Where the marketplaces fetch the product photos. */
const mediaBase = (req: Request) => (process.env.BASE_URL || serverOriginFor(req)).trim().replace(/\/+$/, '');

@Controller('seller-hub/listings')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerListingsController {
  constructor(
    private readonly listings: SellerListingsService,
    private readonly mappings: SellerMappingsService,
  ) {}

  @Get('preview')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'What one marketplace would get for each SKU, and every problem with where to fix it' })
  async preview(@Seller() seller: SellerContext, @Query() query: PreviewQueryDto, @Req() req: Request) {
    return this.listings.preview(seller.businessId, query, mediaBase(req));
  }

  @Get('summary')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'For each marketplace: how many SKUs are ready, with problems, submitted, live, rejected' })
  async summary(@Seller() seller: SellerContext) {
    return this.listings.summary(seller.businessId);
  }

  @Get('matrix')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'SKUs by marketplaces: the state of each and how many problems it has, 50 SKUs a page' })
  async matrix(@Seller() seller: SellerContext, @Query() query: MatrixQueryDto) {
    return this.listings.matrix(seller.businessId, query);
  }

  @Post('status')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'Set the status of many SKUs on one marketplace by hand (at most 5,000)' })
  async saveStatus(@Seller() seller: SellerContext, @Body() dto: SaveStatusDto) {
    return this.listings.saveStatus(seller.businessId, dto);
  }

  @Get('mapping/:platformId')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'How the catalog becomes the file of one marketplace' })
  async mapping(@Seller() seller: SellerContext, @Param('platformId') platformId: string) {
    return this.mappings.get(seller.businessId, platformId);
  }

  @Put('mapping/:platformId')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'Replace the categories and columns of one marketplace; no columns: the standard ones' })
  async saveMapping(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @Body() dto: SaveMappingDto,
  ) {
    return this.mappings.save(seller.businessId, platformId, dto);
  }

  @Post('mapping/:platformId/template')
  @SellerRoute('listings')
  @UseInterceptors(FILE)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: "Read the headings of the marketplace's own file (.xlsx, .xlsm, .csv) and guess the columns",
  })
  async template(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @UploadedFile() file?: Upload,
  ) {
    const { name, buffer } = read(file);
    return this.mappings.template(seller.businessId, platformId, name, buffer);
  }

  @Put(':platformId/:skuId')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'Title, price, status and id of one SKU on one marketplace only' })
  async save(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @Param('skuId', ParseUUIDPipe) skuId: string,
    @Body() dto: SaveListingDto,
    @Req() req: Request,
  ) {
    return this.listings.save(seller.businessId, platformId, skuId, dto, mediaBase(req));
  }

  @Get(':platformId/file')
  @SellerRoute('listings')
  @ApiOperation({
    summary: 'The upload file with every SKU that has no problem; they become "submitted", the others stay "draft"',
  })
  async file(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @Query() { format = 'xlsx', live = false }: ListingFileQueryDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return send(res, await this.listings.file(seller.businessId, platformId, format, live, mediaBase(req)));
  }

  @Post(':platformId/fill')
  @SellerRoute('listings')
  @UseInterceptors(FILE)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: "The same rows, written in the marketplace's own empty .xlsx or .xlsm file (at most 5 MB)" })
  async fill(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @Query() { live = false }: ListingFileQueryDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @UploadedFile() file?: Upload,
  ): Promise<StreamableFile> {
    const { name, buffer } = read(file);
    return send(res, await this.listings.fill(seller.businessId, platformId, name, buffer, live, mediaBase(req)));
  }

  @Get(':platformId/stock-file')
  @SellerRoute('listings')
  @ApiOperation({ summary: 'SKU, stock, price and MRP of the whole catalog, with the prices of this marketplace' })
  async stockFile(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @Query() { format = 'xlsx' }: FileQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    return send(res, await this.listings.stockFile(seller.businessId, platformId, format));
  }

  @Post(':platformId/result')
  @SellerRoute('listings')
  @UseInterceptors(FILE)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: "Read the marketplace's answer file (.xlsx, .csv): live or rejected, the reason, its own id",
  })
  async importResult(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @UploadedFile() file?: Upload,
  ) {
    const { name, buffer } = read(file);
    return this.listings.importResult(seller.businessId, platformId, name, buffer);
  }
}
