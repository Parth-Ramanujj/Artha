import type { IncomingOrder } from '../../orders/incoming-order';
import {
  AdapterError,
  DAY_MS,
  MAX_PAGES,
  tooManyOrders,
  type AdapterCall,
  type AdapterContext,
  type AdapterListing,
  type SellerAdapter,
} from '../adapter';

/** https://www.etsy.com/openapi/generated/oas/3.0.0.json */
const HOST = 'https://openapi.etsy.com/v3';
const SCOPES = 'shops_r listings_r listings_w transactions_r';
const PAGE_SIZE = 100;

interface TokenAnswer {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

/** https://developers.etsy.com/documentation/essentials/authentication */
const grant = (ctx: AdapterContext, form: Record<string, string>) =>
  ctx.request<TokenAnswer>({
    method: 'POST',
    url: `${HOST}/public/oauth/token`,
    form: { client_id: ctx.config.keystring ?? '', ...form },
    login: true,
  });

const headers = (ctx: AdapterContext, token: string) => ({
  'x-api-key': `${ctx.config.keystring}:${ctx.secrets.sharedSecret}`,
  Authorization: `Bearer ${token}`,
});

async function call<T>(ctx: AdapterContext, what: AdapterCall): Promise<T> {
  if (!ctx.secrets.refreshToken) throw new AdapterError('Log in at Etsy first.', 'access');
  const token = await ctx.token(async () => {
    const answer = await grant(ctx, { grant_type: 'refresh_token', refresh_token: ctx.secrets.refreshToken });
    // Each answer has a new one, good for 90 more days.
    await ctx.saveSecrets({ refreshToken: answer.refresh_token });
    return { value: answer.access_token, expiresInS: answer.expires_in };
  });
  return ctx.request<T>({ ...what, url: `${HOST}/application${what.url}`, headers: headers(ctx, token) });
}

interface Money {
  amount: number;
  divisor: number;
  currency_code: string;
}

/** Rupees for one unit of the shop's currency: most shops in India sell in dollars. */
function rate(ctx: AdapterContext, currency: string): number {
  if (currency === 'INR') return 1;
  const rupees = Number(ctx.config.rupeesPerUnit);
  if (!(rupees > 0))
    throw new AdapterError(
      `Your Etsy shop sells in ${currency}. Enter in the connection how many rupees one ${currency} is.`,
      'invalid',
    );
  return rupees;
}

interface Inventory {
  products: {
    sku?: string | null;
    is_deleted?: boolean;
    property_values?: {
      property_id: number;
      property_name?: string;
      scale_id?: number | null;
      value_ids: number[];
      values: string[];
    }[];
    offerings: {
      quantity: number;
      is_enabled: boolean;
      is_deleted?: boolean;
      price: Money;
      readiness_state_id?: number | null;
    }[];
  }[];
  price_on_property?: number[];
  quantity_on_property?: number[];
  sku_on_property?: number[];
  readiness_state_on_property?: number[];
}
type Offering = Inventory['products'][number]['offerings'][number];

const listingId = (listing: AdapterListing): string => {
  if (!/^\d+$/.test(listing.channelListingId ?? ''))
    throw new AdapterError('Enter the Etsy listing number of this SKU in Listings.', 'invalid');
  return listing.channelListingId!;
};

/** Etsy takes only the whole list back, without the fields that it adds itself (getListingInventory, updateListingInventory). */
async function changeInventory(
  ctx: AdapterContext,
  id: string,
  sku: string,
  change: (offering: Offering, mine: boolean) => { quantity: number; price: number },
  differs: 'quantity_on_property' | 'price_on_property',
): Promise<void> {
  const now = await call<Inventory>(ctx, { method: 'GET', url: `/listings/${id}/inventory` });
  const products = now.products.filter(p => !p.is_deleted);
  if (!products.some(p => p.sku === sku))
    throw new AdapterError(`Listing ${id} on Etsy does not have this SKU.`, 'invalid');
  const next = products.map(p => ({
    sku: p.sku ?? '',
    property_values: (p.property_values ?? []).map(v => ({
      property_id: v.property_id,
      property_name: v.property_name,
      scale_id: v.scale_id,
      value_ids: v.value_ids,
      values: v.values,
    })),
    offerings: p.offerings
      .filter(o => !o.is_deleted)
      .map(o => ({
        ...change(o, p.sku === sku),
        is_enabled: o.is_enabled,
        readiness_state_id: o.readiness_state_id ?? null,
      })),
  }));
  const properties = {
    price_on_property: now.price_on_property ?? [],
    quantity_on_property: now.quantity_on_property ?? [],
    sku_on_property: now.sku_on_property ?? [],
    readiness_state_on_property: now.readiness_state_on_property ?? [],
  };
  // One number for all sizes until now: from now on each SKU has its own.
  if (!properties[differs].length) properties[differs] = properties.sku_on_property;

  // Etsy keeps no listing on sale without a single piece.
  if (!next.some(p => p.offerings.some(o => o.is_enabled && o.quantity > 0))) {
    if (differs === 'price_on_property')
      throw new AdapterError('Etsy takes a new price only while a piece is in stock. Try again then.', 'invalid');
    return setState(ctx, id, 'inactive');
  }
  await call(ctx, { method: 'PUT', url: `/listings/${id}/inventory`, json: { products: next, ...properties } });
}

/** updateListing */
const setState = async (ctx: AdapterContext, id: string, state: 'active' | 'inactive'): Promise<void> => {
  await call(ctx, { method: 'PATCH', url: `/shops/${ctx.secrets.shopId}/listings/${id}`, form: { state } });
};

const asIs = (o: Offering) => ({ quantity: o.quantity, price: o.price.amount / o.price.divisor });

interface Receipt {
  receipt_id: number;
  status?: string;
  is_paid?: boolean;
  is_shipped?: boolean;
  created_timestamp: number;
  name?: string | null;
  state?: string | null;
  zip?: string | null;
  shipments?: { carrier_name?: string | null; tracking_code?: string | null }[];
  transactions?: {
    sku?: string | null;
    title?: string | null;
    listing_id?: number;
    quantity: number;
    price: Money;
    expected_ship_date?: number | null;
  }[];
}

function incoming(ctx: AdapterContext, r: Receipt): IncomingOrder {
  const shipBy = (r.transactions ?? []).flatMap(t => t.expected_ship_date ?? []);
  return {
    orderId: String(r.receipt_id),
    status: r.status?.toLowerCase() === 'canceled' ? 'cancelled' : r.is_shipped ? 'shipped' : 'new',
    rawStatus: r.status ?? null,
    orderedAt: new Date(r.created_timestamp * 1000),
    dispatchBy: shipBy.length ? new Date(Math.min(...shipBy) * 1000) : null,
    buyerName: r.name ?? null,
    buyerState: r.state ?? null,
    buyerPincode: r.zip ?? null,
    awb: r.shipments?.[0]?.tracking_code ?? null,
    courier: r.shipments?.[0]?.carrier_name ?? null,
    items: (r.transactions ?? []).map(t => ({
      sku: t.sku || String(t.listing_id ?? ''),
      name: t.title ?? null,
      qty: t.quantity,
      pricePaise: Math.round((t.price.amount / t.price.divisor) * rate(ctx, t.price.currency_code) * 100),
    })),
  };
}

/** Open API v3. Built from Etsy's documentation; not tried with a real account. */
export const etsy: SellerAdapter = {
  id: 'etsy',
  label: 'Etsy Open API',
  platformIds: ['etsy'],
  unproven: true,
  docsUrl: 'https://developers.etsy.com/documentation/',
  howToGetAccess:
    'Etsy lets a seller make an app for their own shop: open etsy.com/developers/your-apps, make one, and add the address shown here as its callback URL. Copy the keystring and shared secret here, then log in at Etsy.',
  configFields: [
    { key: 'keystring', label: 'Keystring' },
    {
      key: 'rupeesPerUnit',
      label: 'Rupees for one unit of your shop currency',
      help: 'Only when your shop does not sell in rupees, for example 88.5 for one dollar.',
      optional: true,
    },
  ],
  secretFields: [{ key: 'sharedSecret', label: 'Shared secret' }],
  capabilities: ['updateStock', 'updatePrice', 'pullOrders'],

  login: {
    url: (ctx, { state, challenge, redirectUri }) =>
      `https://www.etsy.com/oauth/connect?${new URLSearchParams({
        response_type: 'code',
        client_id: ctx.config.keystring,
        redirect_uri: redirectUri,
        scope: SCOPES,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })}`,
    async finish(ctx, { code, verifier, redirectUri }) {
      const answer = await grant(ctx, {
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
      });
      const me = await ctx.request<{ shop_id?: number }>({
        method: 'GET',
        url: `${HOST}/application/users/me`,
        headers: headers(ctx, answer.access_token),
      });
      if (!me.shop_id) throw new AdapterError('This Etsy account has no shop.', 'access');
      return { refreshToken: answer.refresh_token, shopId: String(me.shop_id) };
    },
  },

  /** getShop */
  async healthCheck(ctx) {
    const shop = await call<{ currency_code: string }>(ctx, { method: 'GET', url: `/shops/${ctx.secrets.shopId}` });
    rate(ctx, shop.currency_code);
  },

  async updateStock(ctx, sku, qty, listing) {
    const id = listingId(listing);
    // Artha took it off sale when everything was sold out. The other SKUs still show old numbers there: they start at 0.
    const comesBack =
      listing.paused &&
      qty > 0 &&
      (await call<{ state?: string }>(ctx, { method: 'GET', url: `/listings/${id}` })).state === 'inactive';
    await changeInventory(
      ctx,
      id,
      sku,
      (o, mine) => ({ ...asIs(o), ...(mine ? { quantity: qty } : comesBack && { quantity: 0 }) }),
      'quantity_on_property',
    );
    if (comesBack) await setState(ctx, id, 'active');
  },

  async updatePrice(ctx, sku, pricePaise, _mrpPaise, listing) {
    const price = (o: Offering) => Math.round(pricePaise / rate(ctx, o.price.currency_code)) / 100;
    await changeInventory(
      ctx,
      listingId(listing),
      sku,
      (o, mine) => ({ ...asIs(o), ...(mine && { price: price(o) }) }),
      'price_on_property',
    );
  },

  /** getShopReceipts */
  async pullOrders(ctx, since) {
    const until = new Date(Math.min(since.getTime() + DAY_MS, Date.now()));
    const found: Receipt[] = [];
    for (let page = 0; found.length === page * PAGE_SIZE; page++) {
      if (page === MAX_PAGES) throw tooManyOrders();
      const { results } = await call<{ results: Receipt[] }>(ctx, {
        method: 'GET',
        url: `/shops/${ctx.secrets.shopId}/receipts`,
        query: {
          min_last_modified: String(Math.floor(since.getTime() / 1000)),
          max_last_modified: String(Math.ceil(until.getTime() / 1000)),
          sort_on: 'created',
          sort_order: 'asc',
          limit: String(PAGE_SIZE),
          offset: String(page * PAGE_SIZE),
        },
      });
      found.push(...results);
    }
    // Not paid yet: it comes again when it is.
    const orders = found.filter(r => r.is_paid || r.status?.toLowerCase() === 'canceled').map(r => incoming(ctx, r));
    return { orders, until };
  },
};
