import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { SellerSku } from '../entities/seller-sku.entity';
import { SellerWarehouse, SellerWarehouseStock } from '../entities/seller-warehouse.entity';
import { inChunks } from '../in-chunks';
import type { SaveWarehouseDto } from './catalog.dto';
import { SellerCatalogReader } from './seller-catalog-reader.service';

const MAX_WAREHOUSES = 20;

type WarehouseView = Pick<SellerWarehouse, 'id' | 'name' | 'pincode'>;

/** Pieces of each SKU that are not in the main warehouse: skuId → warehouseId → pieces. */
export type Elsewhere = Map<string, Record<string, number>>;

export const inMainWarehouse = (sku: Pick<SellerSku, 'id' | 'stock'>, elsewhere: Elsewhere): number =>
  sku.stock - Object.values(elsewhere.get(sku.id) ?? {}).reduce((sum, n) => sum + n, 0);

/** The places where stock is kept. The number of pieces is changed only by SellerStockService. */
@Injectable()
export class SellerWarehousesService {
  constructor(
    @InjectRepository(SellerWarehouse, 'data') private readonly warehouses: Repository<SellerWarehouse>,
    @InjectRepository(SellerWarehouseStock, 'data') private readonly placed: Repository<SellerWarehouseStock>,
    private readonly catalog: SellerCatalogReader,
  ) {}

  list(businessId: string): Promise<WarehouseView[]> {
    return this.warehouses.find({
      where: { businessId },
      select: { id: true, name: true, pincode: true },
      order: { name: 'ASC', id: 'ASC' },
    });
  }

  /** Without `skuIds`: for the whole catalog. */
  async elsewhere(businessId: string, skuIds?: string[]): Promise<Elsewhere> {
    const rows = skuIds
      ? await inChunks(skuIds, skuId => this.placed.findBy({ businessId, skuId }))
      : await this.placed.findBy({ businessId });
    const bySku: Elsewhere = new Map();
    for (const { skuId, warehouseId, qty } of rows) bySku.set(skuId, { ...bySku.get(skuId), [warehouseId]: qty });
    return bySku;
  }

  /** Every SKU with its pieces in each warehouse. */
  async stock(businessId: string) {
    const [warehouses, elsewhere, items] = await Promise.all([
      this.list(businessId),
      this.elsewhere(businessId),
      this.catalog.all(businessId),
    ]);
    return {
      warehouses,
      items: items.map(({ sku, product }) => ({
        skuId: sku.id,
        productId: product.id,
        sku: sku.sku,
        name: product.name,
        color: sku.color,
        size: sku.size,
        packSize: sku.packSize,
        total: sku.stock,
        main: inMainWarehouse(sku, elsewhere),
        byWarehouse: elsewhere.get(sku.id) ?? {},
        lowStockAt: sku.lowStockAt,
        low: sku.stock <= (sku.lowStockAt ?? 0),
      })),
    };
  }

  async create(businessId: string, dto: SaveWarehouseDto): Promise<WarehouseView> {
    if ((await this.warehouses.countBy({ businessId })) >= MAX_WAREHOUSES)
      throw new BadRequestException('You can have 20 warehouses besides the main one. Delete one first.');
    const values = this.values(dto);
    const id = (await this.warehouses.insert({ businessId, ...values })).identifiers[0].id as string;
    return { id, ...values };
  }

  async update(businessId: string, id: string, dto: SaveWarehouseDto): Promise<WarehouseView> {
    const values = this.values(dto);
    const { affected } = await this.warehouses.update({ id, businessId }, values);
    if (!affected) throw new NotFoundException('Warehouse not found');
    return { id, ...values };
  }

  private values(dto: SaveWarehouseDto): { name: string; pincode: string | null } {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Give the warehouse a name');
    return { name, pincode: dto.pincode || null };
  }
}
