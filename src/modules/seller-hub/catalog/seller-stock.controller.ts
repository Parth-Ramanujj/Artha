import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { RequireUnscopedKey } from '../../auth/decorators/auth.decorators';
import { Seller, SellerHubArea, SellerRoute, type SellerContext } from '../team/seller-area.guard';
import { SaveWarehouseDto, SetStockDto } from './catalog.dto';
import { SellerStockService } from './seller-stock.service';
import { SellerWarehousesService } from './seller-warehouses.service';

@Controller('seller-hub/stock')
@SellerHubArea()
@RequireUnscopedKey()
export class SellerStockController {
  constructor(
    private readonly stock: SellerStockService,
    private readonly warehouses: SellerWarehousesService,
  ) {}

  @Get()
  @SellerRoute('stock')
  @ApiOperation({ summary: 'Every SKU with its pieces: in all, in each warehouse, and whether they run low' })
  async list(@Seller() seller: SellerContext) {
    return this.warehouses.stock(seller.businessId);
  }

  @Put()
  @SellerRoute('stock')
  @HttpCode(204)
  @ApiOperation({ summary: 'Save the pieces counted in one warehouse (null: the main one), at most 5,000 SKUs' })
  async count(@Seller() seller: SellerContext, @Body() dto: SetStockDto) {
    await this.stock.set(seller.businessId, dto.counts, dto.warehouseId ?? null);
  }

  @Get('warehouses')
  @SellerRoute('stock')
  @ApiOperation({ summary: 'The warehouses besides the main one' })
  async listWarehouses(@Seller() seller: SellerContext) {
    return { items: await this.warehouses.list(seller.businessId) };
  }

  @Post('warehouses')
  @SellerRoute('stock')
  @ApiOperation({ summary: 'Add a warehouse (at most 20)' })
  async create(@Seller() seller: SellerContext, @Body() dto: SaveWarehouseDto) {
    return this.warehouses.create(seller.businessId, dto);
  }

  @Put('warehouses/:id')
  @SellerRoute('stock')
  @ApiOperation({ summary: 'Rename a warehouse' })
  async update(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveWarehouseDto) {
    return this.warehouses.update(seller.businessId, id, dto);
  }

  @Delete('warehouses/:id')
  @SellerRoute('stock')
  @ApiOperation({ summary: 'Delete a warehouse; its pieces move to the main one' })
  async remove(@Seller() seller: SellerContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.stock.removeWarehouse(seller.businessId, id);
  }
}
