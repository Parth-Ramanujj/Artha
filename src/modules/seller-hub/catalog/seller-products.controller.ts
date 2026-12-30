import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import { CATALOG_FIELDS } from './catalog-fields';
import {
  BulkSaveDto,
  CopyProductsDto,
  CreateProductDto,
  ImportOptionsDto,
  ImportProductsDto,
  ListProductsDto,
  PhotoLinkDto,
  SavePhotosDto,
  SaveProductDto,
} from './catalog.dto';
import { SellerCopyService } from './seller-copy.service';
import { MAX_PHOTO_BYTES, SellerPhotosService } from './seller-photos.service';
import { SellerProductFilesService, type UploadedTable } from './seller-product-files.service';
import { SellerProductsService } from './seller-products.service';

const MAX_TABLE_BYTES = 10 * 1024 * 1024;

@Controller('seller-hub/products')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerProductsController {
  constructor(
    private readonly products: SellerProductsService,
    private readonly files: SellerProductFilesService,
    private readonly photos: SellerPhotosService,
    private readonly copies: SellerCopyService,
  ) {}

  @Get()
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'The products of the business with their SKUs, page by page' })
  async list(@Seller() seller: SellerContext, @Query() query: ListProductsDto) {
    return this.products.list(seller.businessId, query);
  }

  @Post()
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Add a product with 1 to 100 SKUs (at most 20,000 SKUs in all)' })
  async create(@Seller() seller: SellerContext, @Body() dto: CreateProductDto) {
    return this.products.create(seller.businessId, dto);
  }

  // ── fixed names before :id ──

  @Get('fields')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'The fields of a product and of a SKU, with their limits' })
  fields() {
    return { items: CATALOG_FIELDS };
  }

  @Get('rows')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Every SKU that is not archived as one flat row, for the grid' })
  async rows(@Seller() seller: SellerContext) {
    return { items: await this.products.rows(seller.businessId) };
  }

  @Post('bulk')
  @SellerRoute('catalog')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Save many products (at most 5,000 rows): each one as a whole, or not at all with the reason',
  })
  async bulk(@Seller() seller: SellerContext, @Body() dto: BulkSaveDto) {
    return this.products.bulk(seller.businessId, dto, seller.name);
  }

  @Get('export.csv')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Every SKU that is not archived as a .csv file, which the import reads back' })
  async export(@Seller() seller: SellerContext, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="products.csv"',
      'Cache-Control': 'no-store',
    });
    return new StreamableFile(await this.files.export(seller.businessId));
  }

  @Post('import/preview')
  @SellerRoute('catalog')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_TABLE_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Read a .csv or .xlsx file (10 MB, 20,000 rows) and guess its columns; nothing is saved' })
  async preview(@Seller() _seller: SellerContext, @UploadedFile() file?: UploadedTable) {
    return this.files.preview(chosen(file));
  }

  @Post('import')
  @SellerRoute('catalog')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_TABLE_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary:
      'Change products from a file, found by their SKU; an empty cell changes nothing. create=true adds new ones',
  })
  async import(
    @Seller() seller: SellerContext,
    @Query() { create }: ImportOptionsDto,
    @Body() dto: ImportProductsDto,
    @UploadedFile() file?: UploadedTable,
  ) {
    return this.files.import(seller.businessId, chosen(file), dto.columns, !!create, seller.name);
  }

  @Post('copy')
  @SellerRoute('catalog')
  @ApiOperation({
    summary:
      'Copy products Artha already has from Shopify or a WhatsApp catalog; changes a product only with updateExisting',
  })
  async copy(@Seller() seller: SellerContext, @Body() dto: CopyProductsDto) {
    return this.copies.copy(seller.businessId, dto, seller.name);
  }

  @Post('examples')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Put 20 example products (SKU DEMO-...) in an empty catalog' })
  async addExamples(@Seller() seller: SellerContext) {
    return this.products.addExamples(seller.businessId);
  }

  @Delete('examples')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Delete the example products; one that is in an order stays' })
  async removeExamples(@Seller() seller: SellerContext) {
    return this.products.removeExamples(seller.businessId);
  }

  // ── one product ──

  @Get(':id')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'One product with its SKUs and photos' })
  async get(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.get(seller.businessId, id);
  }

  @Put(':id')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Change a product, add SKUs or delete some; everything is saved, or nothing' })
  async update(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveProductDto) {
    return this.products.update(seller.businessId, id, dto, seller.name);
  }

  @Delete(':id')
  @SellerRoute('catalog')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a product that was never ordered, with its versions, listings and photos' })
  async remove(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.products.remove(seller.businessId, id);
  }

  @Post(':id/archive')
  @SellerRoute('catalog')
  @HttpCode(200)
  @ApiOperation({ summary: 'Take a product out of the catalog without deleting it' })
  async archive(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.setStatus(seller.businessId, id, 'archived', seller.name);
  }

  @Post(':id/restore-archived')
  @SellerRoute('catalog')
  @HttpCode(200)
  @ApiOperation({ summary: 'Put an archived product back in the catalog' })
  async restoreArchived(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.products.setStatus(seller.businessId, id, 'active', seller.name);
  }

  @Get(':id/versions')
  @SellerRoute('catalog')
  @ApiOperation({
    summary:
      'The last 20 changes of a product, and the last 20 of its photos: who, when, and each value before and after',
  })
  async versions(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.products.versions(seller.businessId, id) };
  }

  @Post(':id/versions/:versionId/restore')
  @SellerRoute('catalog')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Go back to how the product was before a change; the stock stays, and a deleted photo stays deleted',
  })
  async restore(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('versionId', ParseUUIDPipe) versionId: string,
  ) {
    return this.products.restore(seller.businessId, id, versionId, seller.name);
  }

  @Post(':id/images')
  @SellerRoute('catalog')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PHOTO_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Add a photo: JPG, PNG or WebP, at most 8 MB, at most 20 for a product' })
  async uploadPhoto(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: { buffer?: Buffer },
  ) {
    if (!file?.buffer) throw new BadRequestException('Choose a photo');
    return { items: await this.photos.upload(seller.businessId, id, file.buffer, seller.name) };
  }

  @Post(':id/images/link')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Add a photo that is on the internet, by its https link; no copy is kept' })
  async linkPhoto(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PhotoLinkDto) {
    return { items: await this.photos.addLink(seller.businessId, id, dto.url, seller.name) };
  }

  @Put(':id/images')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Save the order of the photos (the first is the main one) and what each shows' })
  async arrangePhotos(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SavePhotosDto,
  ) {
    return { items: await this.photos.arrange(seller.businessId, id, dto.images, seller.name) };
  }

  @Delete(':id/images/:imageId')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Delete a photo and its file' })
  async removePhoto(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('imageId', ParseUUIDPipe) imageId: string,
  ) {
    return { items: await this.photos.remove(seller.businessId, id, imageId, seller.name) };
  }
}

function chosen(file?: Partial<UploadedTable>): UploadedTable {
  if (!file?.buffer) throw new BadRequestException('Choose a file');
  return { originalname: file.originalname ?? '', buffer: file.buffer };
}
