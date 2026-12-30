import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import type { Response } from 'express';
import { AiDailyLimit } from '../../../common/utils/ai-daily-limit';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import { assistStatus } from './llm-providers';
import { DraftDto, PhotosQueryDto, PhotoZipQueryDto } from './seller-assist.dto';
import { SellerAssistService } from './seller-assist.service';

@Controller('seller-hub/assist')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerAssistController {
  constructor(private readonly assist: SellerAssistService) {}

  @Get('status')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'Which AI services can write drafts on this server' })
  status() {
    return assistStatus();
  }

  @Post('draft')
  @SellerRoute('catalog')
  @AiDailyLimit('text')
  @HttpCode(200)
  @ApiOperation({ summary: 'Write a listing text for one product and one marketplace; nothing is saved' })
  async draft(@Seller() seller: SellerContext, @Body() dto: DraftDto) {
    return this.assist.draft(seller.businessId, dto);
  }

  @Get('photos')
  @SellerRoute('catalog')
  @ApiOperation({ summary: "Check every product's photos against the limits of one marketplace" })
  async photos(@Seller() seller: SellerContext, @Query() query: PhotosQueryDto) {
    return this.assist.photos(seller.businessId, query);
  }

  @Get('photos/:platformId/zip')
  @SellerRoute('catalog')
  @ApiOperation({ summary: 'A zip of JPEGs ready for one marketplace: padded with white, never cropped' })
  async photoZip(
    @Seller() seller: SellerContext,
    @Param('platformId') platformId: string,
    @Query() { productIds }: PhotoZipQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const zip = await this.assist.photoZip(seller.businessId, platformId, productIds);
    res.type('application/zip').setHeader('Content-Disposition', `attachment; filename="${zip.fileName}"`);
    await this.assist.writeZip(zip, res);
  }
}
