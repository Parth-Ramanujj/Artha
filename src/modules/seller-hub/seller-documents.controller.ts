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
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { RequireUnscopedKey } from '../auth/decorators/auth.decorators';
import { SaveSellerDocumentDto } from './dto/seller-document.dto';
import { SellerDocumentsService } from './seller-documents.service';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from './team/seller-area.guard';

const MAX_FILE_BYTES = 5 * 1024 * 1024;

@Controller('seller-hub/documents')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerDocumentsController {
  constructor(private readonly documentsService: SellerDocumentsService) {}

  @Get()
  @SellerRoute('papers')
  @ApiOperation({ summary: 'List the papers the business has' })
  async documents(@Seller() seller: SellerContext) {
    return this.documentsService.list(seller.businessId);
  }

  @Post()
  @SellerRoute('papers')
  @ApiOperation({ summary: 'Record a paper: its number and expiry date (at most 50)' })
  async createDocument(@Seller() seller: SellerContext, @Body() dto: SaveSellerDocumentDto) {
    return this.documentsService.create(seller.businessId, dto);
  }

  @Put(':id')
  @SellerRoute('papers')
  @ApiOperation({ summary: 'Change a paper; a field left out keeps its value, null clears it' })
  async updateDocument(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveSellerDocumentDto,
  ) {
    return this.documentsService.update(seller.businessId, id, dto);
  }

  @Delete(':id')
  @SellerRoute('papers')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a paper from the list' })
  async deleteDocument(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.documentsService.remove(seller.businessId, id);
  }

  @Post(':id/file')
  @SellerRoute('papers')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Keep an encrypted copy of a paper: PDF, JPG, PNG or WebP, at most 5 MB; replaces the old copy',
  })
  async uploadDocumentFile(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file?: { buffer?: Buffer },
  ) {
    if (!file?.buffer) throw new BadRequestException('Choose a file');
    return this.documentsService.attach(seller.businessId, id, file.buffer, seller.name);
  }

  @Get(':id/file')
  @SellerRoute('papers')
  @ApiOperation({ summary: 'Download the copy of a paper' })
  async documentFile(
    @Seller() seller: SellerContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    const { buffer, mimeType, name } = await this.documentsService.file(seller.businessId, id);
    res.set({
      'Content-Type': mimeType,
      'Content-Disposition': `attachment; filename="${name}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'no-store',
    });
    return new StreamableFile(buffer);
  }
}
