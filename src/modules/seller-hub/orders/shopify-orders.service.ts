import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Subscription } from 'rxjs';
import { createLogger } from '../../../common/services/logger.service';
import type { ShopifyOrder } from '../../commerce/shopify.api';
import { ShopifyService, SKU_PREFIX } from '../../commerce/shopify.service';
import { SellerCatalogReader } from '../catalog/seller-catalog-reader.service';
import { SHOPIFY } from './order-rules';
import { SellerOrdersService } from './seller-orders.service';

/**
 * The orders of the business's own Shopify store: they take stock like any other, and are only shown here.
 * Shopify tells Artha about new orders only: one that is cancelled there later keeps its pieces here.
 */
@Injectable()
export class ShopifyOrdersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = createLogger('ShopifyOrdersService');
  private subscription?: Subscription;

  constructor(
    private readonly shopify: ShopifyService,
    private readonly catalog: SellerCatalogReader,
    private readonly orders: SellerOrdersService,
  ) {}

  onModuleInit() {
    // shortcut: an order that fails here is only logged, not tried again; keep a queue if that ever happens.
    this.subscription = this.shopify.ordered.subscribe(
      ({ businessId, order }) =>
        void this.add(businessId, order).catch(err =>
          this.logger.warn('A Shopify order could not be added', { businessId, order: order.id, error: String(err) }),
        ),
    );
  }

  onModuleDestroy() {
    this.subscription?.unsubscribe();
  }

  /** The same order again changes nothing: its number holds the id Shopify gave it. */
  async add(businessId: string, order: ShopifyOrder): Promise<void> {
    if (!order.items.length || !(await this.catalog.hasAny(businessId))) return;
    const lines = order.items.map(item => ({ item, copied: item.productId && `${SKU_PREFIX}${item.productId}` }));
    const known = await this.catalog.bySku(
      businessId,
      lines.flatMap(({ item, copied }) => [item.sku, copied]).filter(Boolean),
    );
    await this.orders.ingest(businessId, SHOPIFY, [
      {
        orderId: `${order.number.slice(0, 50)} (${order.id})`,
        // Not an open one: Shopify is where it gets packed, so here nothing is to be handed over in time.
        status: 'delivered',
        orderedAt: order.orderedAt,
        buyerName: order.buyerName,
        buyerState: order.buyerState,
        buyerPincode: order.buyerPincode,
        items: lines.map(({ item, copied }) => ({
          sku: [item.sku, copied].find(sku => known.has(sku)) || item.sku || copied || item.name || '-',
          name: item.name,
          qty: item.qty,
          // Another currency is not rupees: 0 shows that the price is not known.
          pricePaise: order.currency === 'INR' ? Math.round(item.price * 100) : 0,
        })),
      },
    ]);
  }
}
