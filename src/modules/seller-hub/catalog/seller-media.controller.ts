import { Controller, Get, NotFoundException, Param, Res, StreamableFile } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../../auth/decorators/auth.decorators';
import { SellerPhotosService } from './seller-photos.service';

/** Public: the marketplaces fetch product photos from here. */
@ApiTags('seller-hub')
@Controller('seller-media')
export class SellerMediaController {
  constructor(private readonly photos: SellerPhotosService) {}

  @Public()
  @SkipThrottle({ short: true }) // a page of the catalog shows more than 50 photos at once
  @Get(':name')
  @ApiOperation({ summary: 'A product photo, by its random name' })
  async photo(@Param('name') name: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const file = await this.photos.file(name);
    if (!file) throw new NotFoundException('Not found');
    res.set({
      'Content-Type': file.mimeType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable', // a new photo gets a new name
    });
    return new StreamableFile(file.data);
  }
}
