import type { IncomingOrder } from '../../orders/incoming-order';
import {
  AdapterError,
  DAY_MS,
  MAX_PAGES,
  tooManyOrders,
  type AdapterCall,
  type AdapterContext,
  type SellerAdapter,
} from '../adapter';

/** India is served by the Europe address: https://developer-docs.amazon.com/sp-api/docs/sp-api-endpoints */
const API = 'https://sellingpartnerapi-eu.amazon.com';
const TOKEN_URL = 'https://api.amazon.com/auth/o2/token';
/** Amazon.in: https://developer-docs.amazon.com/sp-api/docs/marketplace-ids */
const INDIA = 'A21TJRUUN4KGV';
/** Amazon refuses an end time that is almost now. */
const SETTLE_MS = 2 * 60_000;

/** https://developer-docs.amazon.com/sp-api/docs/connecting-to-the-selling-partner-api */
async function call<T>(ctx: AdapterContext, what: AdapterCall): Promise<T> {
  const token = await ctx.token(async () => {
    const answer = await ctx.request<{ access_token: string; expires_in: number }>({
      method: 'POST',
      url: TOKEN_URL,
      form: {
        grant_type: 'refresh_token',
        refresh_token: ctx.secrets.refreshToken ?? '',
        client_id: ctx.config.clientId ?? '',
        client_secret: ctx.secrets.clientSecret ?? '',
      },
      login: true,
    });
    return { value: answer.access_token, expiresInS: answer.expires_in };
  });
  return ctx.request<T>({
    ...what,
    url: `${API}${what.url}`,
    headers: {
      'x-amz-access-token': token,
      'x-amz-date': new Date().toISOString().replace(/[-:]|\.\d{3}/g, ''),
      'user-agent': 'Artha/1.0 (Language=JavaScript)',
    },
  });
}

/** https://developer-docs.amazon.com/sp-api/reference/patchlistingsitem */
async function patch(ctx: AdapterContext, sku: string, attribute: string, value: object): Promise<void> {
  const answer = await call<{ status?: string; issues?: { severity?: string; message?: string }[] }>(ctx, {
    method: 'PATCH',
    url: `/listings/2021-08-01/items/${encodeURIComponent(ctx.config.sellerId ?? '')}/${encodeURIComponent(sku)}`,
    query: { marketplaceIds: INDIA },
    json: { productType: 'PRODUCT', patches: [{ op: 'merge', path: `/attributes/${attribute}`, value: [value] }] },
  });
  // A refused value also comes with HTTP 200.
  if (answer?.status !== 'ACCEPTED')
    throw new AdapterError(
      `Amazon did not accept it: ${answer?.issues?.find(i => i.severity === 'ERROR')?.message ?? 'no reason given'}`,
      'invalid',
    );
}

interface AmazonOrder {
  orderId: string;
  createdTime: string;
  fulfillment?: { fulfillmentStatus?: string; shipByWindow?: { latestDateTime?: string } };
  buyer?: { buyerName?: string };
  recipient?: { deliveryAddress?: { name?: string; stateOrRegion?: string; postalCode?: string } };
  packages?: { trackingNumber?: string; carrier?: string }[];
  orderItems?: {
    quantityOrdered?: number;
    product?: { sellerSku?: string; title?: string; asin?: string; price?: { unitPrice?: { amount?: string } } };
  }[];
}

const STATUS: Record<string, IncomingOrder['status']> = {
  UNSHIPPED: 'new',
  PARTIALLY_SHIPPED: 'accepted',
  SHIPPED: 'shipped',
  CANCELLED: 'cancelled',
};
/** The buyer has not paid yet, and Amazon gives no price; it comes again as UNSHIPPED. */
const NOT_YET = ['PENDING', 'PENDING_AVAILABILITY', 'INVOICE_UNCONFIRMED'];

function incoming(order: AmazonOrder): IncomingOrder {
  const raw = order.fulfillment?.fulfillmentStatus ?? '';
  const address = order.recipient?.deliveryAddress;
  const shipBy = order.fulfillment?.shipByWindow?.latestDateTime;
  return {
    orderId: order.orderId,
    status: STATUS[raw] ?? null,
    rawStatus: raw || null,
    orderedAt: new Date(order.createdTime),
    dispatchBy: shipBy ? new Date(shipBy) : null,
    buyerName: address?.name ?? order.buyer?.buyerName ?? null,
    buyerState: address?.stateOrRegion ?? null,
    buyerPincode: address?.postalCode ?? null,
    awb: order.packages?.[0]?.trackingNumber ?? null,
    courier: order.packages?.[0]?.carrier ?? null,
    items: (order.orderItems ?? []).map(({ product, quantityOrdered }) => ({
      sku: product?.sellerSku ?? product?.asin ?? '',
      name: product?.title ?? null,
      qty: quantityOrdered ?? 0,
      // The price on the website, GST included.
      pricePaise: Math.round(Number(product?.price?.unitPrice?.amount ?? 0) * 100),
    })),
  };
}

/** Selling Partner API. Built from Amazon's documentation; not tried with a real account. */
export const amazon: SellerAdapter = {
  id: 'amazon',
  label: 'Amazon Selling Partner API',
  platformIds: ['amazon-in'],
  unproven: true,
  docsUrl: 'https://developer-docs.amazon.com/sp-api/docs/what-is-the-selling-partner-api',
  howToGetAccess:
    'In Seller Central open Apps and Services, Develop Apps. Register as a developer, make an app with the roles Product Listing and Inventory and Order Tracking, authorize it for your own account, and copy the four values here.',
  configFields: [
    { key: 'sellerId', label: 'Seller ID', help: 'Seller Central: Settings, Account Info, Your Merchant Token.' },
    { key: 'clientId', label: 'LWA client ID' },
  ],
  secretFields: [
    { key: 'clientSecret', label: 'LWA client secret' },
    { key: 'refreshToken', label: 'Refresh token' },
  ],
  capabilities: ['updateStock', 'updatePrice', 'pullOrders'],

  /** https://developer-docs.amazon.com/sp-api/reference/getmarketplaceparticipations */
  async healthCheck(ctx) {
    const { payload } = await call<{
      payload?: { marketplace?: { id?: string }; participation?: { isParticipating?: boolean } }[];
    }>(ctx, { method: 'GET', url: '/sellers/v1/marketplaceParticipations' });
    if (!payload?.some(p => p.marketplace?.id === INDIA && p.participation?.isParticipating))
      throw new AdapterError('This Amazon account does not sell on Amazon.in.', 'access');
  },

  /** https://developer-docs.amazon.com/sp-api/docs/merge-a-listing */
  updateStock: (ctx, sku, quantity) =>
    patch(ctx, sku, 'fulfillment_availability', { fulfillment_channel_code: 'DEFAULT', quantity }),

  /** https://developer-docs.amazon.com/sp-api/docs/manage-purchasable-offer */
  updatePrice(ctx, sku, pricePaise, mrpPaise) {
    const price = (paise: number) => [{ schedule: [{ value_with_tax: paise / 100 }] }];
    return patch(ctx, sku, 'purchasable_offer', {
      marketplace_id: INDIA,
      currency: 'INR',
      audience: 'ALL',
      our_price: price(pricePaise),
      ...(mrpPaise !== null && { maximum_retail_price: price(mrpPaise) }),
    });
  },

  /** https://developer-docs.amazon.com/sp-api/reference/searchorders (v0 ends on 27 March 2027) */
  async pullOrders(ctx, since) {
    const until = new Date(Math.min(since.getTime() + DAY_MS, Date.now() - SETTLE_MS));
    if (until <= since) return { orders: [], until: since };
    const found: AmazonOrder[] = [];
    let paginationToken: string | undefined;
    for (let page = 0; page === 0 || paginationToken; page++) {
      if (page === MAX_PAGES) throw tooManyOrders();
      const answer: { orders?: AmazonOrder[]; pagination?: { nextToken?: string } } = await call(ctx, {
        method: 'GET',
        url: '/orders/2026-01-01/orders',
        query: {
          marketplaceIds: INDIA,
          lastUpdatedAfter: since.toISOString(),
          lastUpdatedBefore: until.toISOString(),
          fulfilledBy: 'MERCHANT',
          includedData: 'BUYER,RECIPIENT,FULFILLMENT,PACKAGES',
          ...(paginationToken && { paginationToken }),
        },
      });
      found.push(...(answer.orders ?? []));
      paginationToken = answer.pagination?.nextToken;
    }
    const orders = found.filter(o => !NOT_YET.includes(o.fulfillment?.fulfillmentStatus ?? '')).map(incoming);
    return { orders, until };
  },
};
