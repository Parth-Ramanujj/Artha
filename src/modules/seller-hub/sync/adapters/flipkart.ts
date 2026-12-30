import type { OrderStatus } from '../../entities/seller-order.entity';
import type { IncomingOrder } from '../../orders/incoming-order';
import {
  AdapterError,
  DAY_MS,
  tooManyOrders,
  type AdapterCall,
  type AdapterContext,
  type SellerAdapter,
} from '../adapter';

/** https://seller.flipkart.com/api-docs/FMSAPI.html */
const HOST = 'https://api.flipkart.net';
/** Of a search: 20 shipments a page, 5,000 in all. */
const PAGE_SIZE = 20;
const MAX_SEARCH_PAGES = 250;
/** Addresses and tracking numbers in one call. */
const DETAILS_AT_ONCE = 25;
/** A shipment can only be searched by the day of its order, so this far back we see that it was shipped or delivered. */
const SHIPPED_BACK_MS = 14 * DAY_MS;

async function call<T>(ctx: AdapterContext, what: AdapterCall): Promise<T> {
  const token = await ctx.token(async () => {
    const answer = await ctx.request<{ access_token: string; expires_in: number }>({
      method: 'GET',
      url: `${HOST}/oauth-service/oauth/token`,
      query: { grant_type: 'client_credentials', scope: 'Seller_Api' },
      headers: {
        Authorization: `Basic ${Buffer.from(`${ctx.config.appId}:${ctx.secrets.appSecret}`).toString('base64')}`,
      },
      login: true,
    });
    return { value: answer.access_token, expiresInS: answer.expires_in };
  });
  return ctx.request<T>({
    ...what,
    url: what.url.startsWith('https://') ? what.url : `${HOST}/sellers${what.url}`,
    headers: { Authorization: `Bearer ${token}` },
  });
}

/** https://seller.flipkart.com/api-docs/listing-api-docs/LMAPIRef.html (POST /listings/v3/details) */
async function listingOf(ctx: AdapterContext, sku: string) {
  const { available } = await call<{
    available?: Record<string, { product_id?: string; locations?: { id: string }[] } | undefined>;
  }>(ctx, { method: 'POST', url: '/listings/v3/details', json: { sku_ids: [sku] } });
  const found = available?.[sku];
  if (!found?.product_id) throw new AdapterError('Flipkart does not know this SKU.', 'invalid');
  return { productId: found.product_id, locations: found.locations ?? [] };
}

interface Refusal {
  description?: string;
}
/** Update price and update inventory: https://seller.flipkart.com/api-docs/listing-api-docs/LMAPIRef.html */
async function update(ctx: AdapterContext, what: 'inventory' | 'price', sku: string, value: object): Promise<void> {
  const answer = await call<
    Record<string, { status?: string; errors?: Refusal[]; attribute_errors?: Refusal[] } | undefined>
  >(ctx, { method: 'POST', url: `/listings/v3/update/${what}`, json: { [sku]: value } });
  const result = answer?.[sku];
  // A refused SKU also comes with HTTP 200.
  if (!['success', 'warning'].includes(result?.status?.toLowerCase() ?? ''))
    throw new AdapterError(
      `Flipkart did not accept it: ${[...(result?.errors ?? []), ...(result?.attribute_errors ?? [])][0]?.description ?? 'no reason given'}`,
      'invalid',
    );
}

interface Shipment {
  shipmentId: string;
  dispatchByDate?: string;
  orderItems?: {
    orderId: string;
    orderItemId: string;
    orderDate?: string;
    status?: string;
    sku?: string;
    fsn?: string;
    title?: string;
    quantity?: number;
    priceComponents?: { sellingPrice?: number };
  }[];
}

interface Courier {
  vendorName?: string;
  trackingId?: string;
}
interface ShipmentDetails {
  shipmentId: string;
  deliveryAddress?: { firstName?: string; lastName?: string; state?: string; stateName?: string; pincode?: string };
  subShipments?: { courierDetails?: { pickupDetails?: Courier; deliveryDetails?: Courier } }[];
}

/** https://seller.flipkart.com/api-docs/order-api-docs/OMAPIRef.html (POST /v3/shipments/filter) */
async function search(ctx: AdapterContext, filter: object): Promise<Shipment[]> {
  const found: Shipment[] = [];
  let next: string | undefined;
  for (let page = 0; page === 0 || next; page++) {
    if (page === MAX_SEARCH_PAGES) throw tooManyOrders();
    const answer: { hasMore?: boolean; nextPageUrl?: string; shipments?: Shipment[] } = await call(
      ctx,
      next
        ? { method: 'GET', url: next }
        : { method: 'POST', url: '/v3/shipments/filter', json: { filter, pagination: { pageSize: PAGE_SIZE } } },
    );
    found.push(...(answer.shipments ?? []));
    next = answer.hasMore ? answer.nextPageUrl?.replace(/^http:/, 'https:').replace(/^\/sellers(?=\/)/, '') : undefined;
  }
  return found;
}

/** From the start to the end of its life; an order with several shipments is as far as its slowest one. */
const PROGRESS: OrderStatus[] = ['new', 'accepted', 'packed', 'shipped', 'delivered'];
const STATUS: Record<string, OrderStatus> = {
  APPROVED: 'new',
  PACKING_IN_PROGRESS: 'accepted',
  FORM_FAILED: 'accepted',
  PACKED: 'packed',
  READY_TO_DISPATCH: 'packed',
  PICKUP_COMPLETE: 'shipped',
  SHIPPED: 'shipped',
  DELIVERED: 'delivered',
  // The seller records the return with the state of the goods, which decides about the stock.
  RETURN_REQUESTED: 'delivered',
  RETURNED: 'delivered',
  CANCELLED: 'cancelled',
};

function toOrders(shipments: Shipment[], details: Map<string, ShipmentDetails>): IncomingOrder[] {
  type Line = { shipment: Shipment; item: NonNullable<Shipment['orderItems']>[number] };
  const orders = new Map<string, Map<string, Line>>();
  for (const shipment of shipments)
    for (const item of shipment.orderItems ?? []) {
      const lines = orders.get(item.orderId) ?? new Map<string, Line>();
      orders.set(item.orderId, lines.set(item.orderItemId, { shipment, item }));
    }
  return [...orders].map(([orderId, byItem]) => {
    const lines = [...byItem.values()];
    const open = lines.filter(l => STATUS[l.item.status ?? ''] !== 'cancelled');
    const shown = open.length ? open : lines;
    const known = shown.map(l => STATUS[l.item.status ?? '']).filter(Boolean);
    const about = shown.map(l => details.get(l.shipment.shipmentId)).find(Boolean);
    const address = about?.deliveryAddress;
    const { deliveryDetails, pickupDetails } = about?.subShipments?.[0]?.courierDetails ?? {};
    const courier = deliveryDetails?.trackingId ? deliveryDetails : pickupDetails;
    const dispatchBy = shown
      .map(l => l.shipment.dispatchByDate)
      .filter((d): d is string => !!d)
      .sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    return {
      orderId,
      status: known.sort((a, b) => PROGRESS.indexOf(a) - PROGRESS.indexOf(b))[0] ?? null,
      rawStatus: [...new Set(shown.map(l => l.item.status).filter(Boolean))].join(', ') || null,
      orderedAt: new Date(shown[0].item.orderDate ?? Date.now()),
      dispatchBy: dispatchBy ? new Date(dispatchBy) : null,
      buyerName: [address?.firstName, address?.lastName].filter(Boolean).join(' ') || null,
      buyerState: address?.state ?? address?.stateName ?? null,
      buyerPincode: address?.pincode ?? null,
      awb: courier?.trackingId ?? null,
      courier: courier?.vendorName ?? null,
      items: shown.map(({ item }) => ({
        sku: item.sku ?? item.fsn ?? '',
        name: item.title ?? null,
        qty: item.quantity ?? 0,
        pricePaise: Math.round((item.priceComponents?.sellingPrice ?? 0) * 100),
      })),
    };
  });
}

/** Marketplace Seller API v3. Built from Flipkart's documentation; not tried with a real account. */
export const flipkart: SellerAdapter = {
  id: 'flipkart',
  label: 'Flipkart Seller API',
  platformIds: ['flipkart'],
  unproven: true,
  docsUrl: 'https://seller.flipkart.com/api-docs/FMSAPI.html',
  howToGetAccess:
    'In the Flipkart Seller Hub open Manage Profile, Developer Access, and make a self access application. Copy its application ID and secret here. Flipkart forbids giving your key to other companies: use this only on your own server.',
  configFields: [
    { key: 'appId', label: 'Application ID' },
    {
      key: 'locationId',
      label: 'Location ID',
      help: 'Only when you send from more than one address: the one that gets the stock.',
      optional: true,
    },
  ],
  secretFields: [{ key: 'appSecret', label: 'Application secret' }],
  capabilities: ['updateStock', 'updatePrice', 'pullOrders'],

  /** The smallest search: open shipments, one on the page. */
  async healthCheck(ctx) {
    await call(ctx, {
      method: 'POST',
      url: '/v3/shipments/filter',
      json: { filter: { type: 'preDispatch', states: ['APPROVED'] }, pagination: { pageSize: 1 } },
    });
  },

  async updateStock(ctx, sku, qty) {
    const { productId, locations } = await listingOf(ctx, sku);
    const wanted = ctx.config.locationId;
    const place = wanted ? locations.find(l => l.id === wanted) : locations.length === 1 ? locations[0] : undefined;
    if (!place)
      throw new AdapterError(
        'Enter the Location ID in the connection: Flipkart has none or several for this SKU.',
        'invalid',
      );
    await update(ctx, 'inventory', sku, { product_id: productId, locations: [{ id: place.id, inventory: qty }] });
  },

  async updatePrice(ctx, sku, pricePaise, mrpPaise) {
    if (mrpPaise === null) throw new AdapterError('Flipkart needs the MRP. Enter it in the catalog.', 'invalid');
    const { productId } = await listingOf(ctx, sku);
    // Flipkart takes whole rupees only. Its field table says sellingPrice, all its examples say selling_price.
    const price = {
      mrp: Math.round(mrpPaise / 100),
      selling_price: Math.round(pricePaise / 100),
      currency: 'INR',
    };
    await update(ctx, 'price', sku, { product_id: productId, price });
  },

  async pullOrders(ctx, since) {
    const until = new Date();
    const range = (from: Date) => ({ from: from.toISOString(), to: until.toISOString() });
    const shipments: Shipment[] = [];
    // Later ones win: a shipment that moved on while we were reading is in two answers.
    shipments.push(
      ...(await search(ctx, {
        type: 'preDispatch',
        states: ['APPROVED', 'PACKING_IN_PROGRESS', 'PACKED', 'FORM_FAILED', 'READY_TO_DISPATCH'],
      })),
    );
    for (const kind of ['NORMAL', 'SELF'])
      shipments.push(
        ...(await search(ctx, {
          type: 'postDispatch',
          states: ['SHIPPED', 'DELIVERED', 'PICKUP_COMPLETE'],
          shipmentTypes: [kind],
          orderDate: range(new Date(since.getTime() - SHIPPED_BACK_MS)),
        })),
      );
    for (const cancellationType of ['marketplaceCancellation', 'sellerCancellation', 'buyerCancellation'])
      shipments.push(
        ...(await search(ctx, {
          type: 'cancelled',
          states: ['CANCELLED'],
          cancellationType,
          cancellationDate: range(since),
        })),
      );

    // GET /v3/shipments/{shipmentIds}: state, PIN code and tracking number.
    const details = new Map<string, ShipmentDetails>();
    const ids = [...new Set(shipments.map(s => s.shipmentId))];
    for (let i = 0; i < ids.length; i += DETAILS_AT_ONCE) {
      const answer = await call<{ shipments?: ShipmentDetails[] }>(ctx, {
        method: 'GET',
        url: `/v3/shipments/${ids.slice(i, i + DETAILS_AT_ONCE).join(',')}`,
      });
      for (const d of answer.shipments ?? []) details.set(d.shipmentId, d);
    }
    return { orders: toOrders(shipments, details), until };
  },
};
