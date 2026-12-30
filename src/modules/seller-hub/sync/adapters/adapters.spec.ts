import { type AdapterCall, type AdapterContext, type AdapterListing } from '../adapter';
import { amazon } from './amazon';
import { etsy } from './etsy';
import { flipkart } from './flipkart';

/** Answers by "METHOD part of the address"; a list gives one answer after the other. Shapes as in the documentation. */
function shop(answers: Record<string, unknown>, more: Partial<AdapterContext> = {}) {
  const calls: AdapterCall[] = [];
  const context: AdapterContext = {
    connectionId: 'conn-1',
    config: {},
    secrets: {},
    request: <T>(call: AdapterCall) => {
      calls.push(call);
      const key = Object.keys(answers).find(k => {
        const [method, part] = k.split(' ');
        return method === call.method && call.url.includes(part);
      });
      if (!key) return Promise.reject(new Error(`No answer for ${call.method} ${call.url}`));
      const answer = answers[key];
      return Promise.resolve((Array.isArray(answer) ? answer.shift() : answer) as T);
    },
    token: async get => (await get()).value,
    saveSecrets: () => Promise.resolve(),
    someSkus: () => Promise.resolve([]),
    ...more,
  };
  const sent = (method: string, part: string) => calls.filter(c => c.method === method && c.url.includes(part));
  return { context, calls, sent };
}
const LISTING: AdapterListing = { channelListingId: '900', paused: false };
const HOUR = 60 * 60_000;

describe('Amazon', () => {
  const TOKEN = { 'POST auth/o2/token': { access_token: 'Atza', expires_in: 3600 } };
  const KEYS = { config: { sellerId: 'A1', clientId: 'c' }, secrets: { clientSecret: 's', refreshToken: 'r' } };

  it('sends stock and rupee prices for India only, with the SKU safe in the address', async () => {
    const { context, sent } = shop({ ...TOKEN, 'PATCH items/A1/': { status: 'ACCEPTED' } }, KEYS);
    await amazon.updateStock(context, 'RED/M 1', 3, LISTING);
    await amazon.updatePrice(context, 'RED/M 1', 149_900, 199_950, LISTING);
    const [stock, price] = sent('PATCH', '');
    expect(stock.url).toMatch(/\/items\/A1\/RED%2FM%201$/);
    expect(stock.query).toEqual({ marketplaceIds: 'A21TJRUUN4KGV' });
    expect(stock.json).toMatchObject({
      patches: [
        {
          path: '/attributes/fulfillment_availability',
          value: [{ fulfillment_channel_code: 'DEFAULT', quantity: 3 }],
        },
      ],
    });
    expect(price.json).toMatchObject({
      patches: [
        {
          value: [
            {
              currency: 'INR',
              our_price: [{ schedule: [{ value_with_tax: 1499 }] }],
              maximum_retail_price: [{ schedule: [{ value_with_tax: 1999.5 }] }],
            },
          ],
        },
      ],
    });
  });

  it('does not take a refusal with HTTP 200 for a success', async () => {
    const answer = { status: 'INVALID', issues: [{ severity: 'ERROR', message: 'SKU does not exist' }] };
    const { context } = shop({ ...TOKEN, 'PATCH items': answer }, KEYS);
    await expect(amazon.updateStock(context, 'X', 3, LISTING)).rejects.toMatchObject({
      kind: 'invalid',
      message: 'Amazon did not accept it: SKU does not exist',
    });
  });

  it('works only with an account that sells in India', async () => {
    const payload = [{ marketplace: { id: 'ATVPDKIKX0DER' }, participation: { isParticipating: true } }];
    const { context } = shop({ ...TOKEN, 'GET marketplaceParticipations': { payload } }, KEYS);
    await expect(amazon.healthCheck(context)).rejects.toMatchObject({ kind: 'access' });
  });

  it('reads all pages of one day, and leaves an order that is not paid for later', async () => {
    const order = (orderId: string, fulfillmentStatus: string) => ({
      orderId,
      createdTime: '2026-12-20T10:00:00Z',
      fulfillment: { fulfillmentStatus, shipByWindow: { latestDateTime: '2026-12-22T18:29:59Z' } },
      recipient: { deliveryAddress: { name: 'Asha', stateOrRegion: 'GUJARAT', postalCode: '380001' } },
      orderItems: [
        {
          quantityOrdered: 2,
          product: { sellerSku: 'SKU-1', title: 'Shirt', asin: 'B0', price: { unitPrice: { amount: '499.50' } } },
        },
      ],
    });
    const { context, sent } = shop(
      {
        ...TOKEN,
        'GET orders/2026-01-01': [
          { orders: [order('1', 'UNSHIPPED'), order('2', 'PENDING')], pagination: { nextToken: 'next' } },
          { orders: [order('3', 'SHIPPED')] },
        ],
      },
      KEYS,
    );
    const since = new Date('2026-12-20T00:00:00Z');
    const { orders, until } = await amazon.pullOrders(context, since);
    expect(until).toEqual(new Date('2026-12-21T00:00:00Z'));
    expect(sent('GET', 'orders').map(c => c.query?.paginationToken)).toEqual([undefined, 'next']);
    expect(orders.map(o => [o.orderId, o.status])).toEqual([
      ['1', 'new'],
      ['3', 'shipped'],
    ]);
    expect(orders[0]).toMatchObject({
      ...{ buyerState: 'GUJARAT', buyerPincode: '380001', dispatchBy: new Date('2026-12-22T18:29:59Z') },
      items: [{ sku: 'SKU-1', name: 'Shirt', qty: 2, pricePaise: 49_950 }],
    });
  });
});

describe('Flipkart', () => {
  const KEYS = { config: { appId: 'app' }, secrets: { appSecret: 's' } };
  const listed = (locations: string[]) => ({
    'GET oauth/token': { access_token: 't', expires_in: 3600 },
    'POST listings/v3/details': {
      available: { 'SKU-1': { product_id: 'FSN1', locations: locations.map(id => ({ id })) } },
    },
  });

  it('sends the stock to the only place, and asks which one when there are several', async () => {
    const ok = { 'POST update/inventory': { 'SKU-1': { status: 'SUCCESS' } } };
    const one = shop({ ...listed(['LOC1']), ...ok }, KEYS);
    await flipkart.updateStock(one.context, 'SKU-1', 0, LISTING);
    expect(one.sent('POST', 'update/inventory')[0].json).toEqual({
      'SKU-1': { product_id: 'FSN1', locations: [{ id: 'LOC1', inventory: 0 }] },
    });

    const two = shop({ ...listed(['LOC1', 'LOC2']), ...ok }, KEYS);
    await expect(flipkart.updateStock(two.context, 'SKU-1', 4, LISTING)).rejects.toMatchObject({ kind: 'invalid' });
    two.context.config = { ...KEYS.config, locationId: 'LOC2' };
    await flipkart.updateStock(two.context, 'SKU-1', 4, LISTING);
    expect(two.sent('POST', 'update/inventory').map(c => c.json)).toEqual([
      { 'SKU-1': { product_id: 'FSN1', locations: [{ id: 'LOC2', inventory: 4 }] } },
    ]);
  });

  it('sends prices in whole rupees, needs the MRP, and sees a refusal inside HTTP 200', async () => {
    const { context, sent } = shop(
      {
        ...listed(['LOC1']),
        'POST update/price': [
          { 'SKU-1': { status: 'success' } },
          { 'SKU-1': { status: 'failure', errors: [{ description: 'Price above MRP' }] } },
        ],
      },
      KEYS,
    );
    await flipkart.updatePrice(context, 'SKU-1', 49_900, 99_950, LISTING);
    expect(sent('POST', 'update/price')[0].json).toEqual({
      'SKU-1': { product_id: 'FSN1', price: { mrp: 1000, selling_price: 499, currency: 'INR' } },
    });
    await expect(flipkart.updatePrice(context, 'SKU-1', 49_900, 100, LISTING)).rejects.toMatchObject({
      kind: 'invalid',
      message: 'Flipkart did not accept it: Price above MRP',
    });
    await expect(flipkart.updatePrice(context, 'SKU-1', 49_900, null, LISTING)).rejects.toThrow('needs the MRP');
  });

  it('makes one order of several shipments, as far as the slowest, without the cancelled part', async () => {
    const item = (orderId: string, orderItemId: string, status: string) => ({
      ...{ orderId, orderItemId, status, orderDate: '2026-12-28T10:00:00.000+05:30' },
      ...{ sku: `SKU-${orderItemId}`, title: 'Shirt', quantity: 1, priceComponents: { sellingPrice: 499 } },
    });
    const none = { hasMore: false, shipments: [] };
    const { context, sent } = shop(
      {
        ...listed([]),
        'POST shipments/filter': [
          {
            hasMore: true,
            nextPageUrl: '/sellers/v3/shipments/filter?next=2',
            shipments: [
              {
                shipmentId: 'S1',
                dispatchByDate: '2026-12-29T14:00:00+05:30',
                orderItems: [item('OD1', '1', 'PACKED')],
              },
            ],
          },
          { hasMore: false, shipments: [{ shipmentId: 'S2', orderItems: [item('OD1', '2', 'SHIPPED')] }] },
          none,
          {
            hasMore: false,
            shipments: [
              { shipmentId: 'S3', orderItems: [item('OD1', '3', 'CANCELLED')] },
              { shipmentId: 'S4', orderItems: [item('OD2', '4', 'CANCELLED')] },
            ],
          },
          none,
          none,
        ],
        'GET shipments/filter': {
          hasMore: false,
          shipments: [{ shipmentId: 'S5', orderItems: [item('OD3', '5', 'APPROVED')] }],
        },
        'GET v3/shipments/S': {
          shipments: [
            {
              shipmentId: 'S1',
              deliveryAddress: { firstName: 'Asha', state: 'Gujarat', pincode: '380001' },
              subShipments: [{ courierDetails: { deliveryDetails: { vendorName: 'Ekart', trackingId: 'FMPP1' } } }],
            },
          ],
        },
      },
      KEYS,
    );
    const { orders } = await flipkart.pullOrders(context, new Date(Date.now() - HOUR));
    expect(sent('GET', 'filter')[0].url).toBe('https://api.flipkart.net/sellers/v3/shipments/filter?next=2');
    expect(orders.map(o => [o.orderId, o.status, o.items.map(i => i.sku)])).toEqual([
      ['OD1', 'packed', ['SKU-1', 'SKU-2']],
      ['OD3', 'new', ['SKU-5']],
      ['OD2', 'cancelled', ['SKU-4']],
    ]);
    expect(orders[0]).toMatchObject({
      ...{ buyerName: 'Asha', buyerState: 'Gujarat', buyerPincode: '380001', awb: 'FMPP1', courier: 'Ekart' },
      dispatchBy: new Date('2026-12-29T08:30:00Z'),
    });
    expect(orders[0].items[0].pricePaise).toBe(49_900);
  });
});

describe('Etsy', () => {
  const usd = (amount: number) => ({ amount, divisor: 100, currency_code: 'USD' });
  const KEYS = {
    config: { keystring: 'key', rupeesPerUnit: '80' },
    secrets: { sharedSecret: 's', refreshToken: 'r1', shopId: '5' },
  };
  const product = (sku: string, quantity: number) => ({
    ...{ product_id: 1, sku, is_deleted: false },
    property_values: [
      { property_id: 100, property_name: 'Size', scale_id: null, scale_name: null, value_ids: [1], values: [sku] },
    ],
    offerings: [
      { offering_id: 2, quantity, is_enabled: true, is_deleted: false, price: usd(2500), readiness_state_id: 7 },
    ],
  });
  const etsyShop = (products: object[], state = 'active', more: Partial<AdapterContext> = {}) =>
    shop(
      {
        'POST oauth/token': { access_token: 't', refresh_token: 'r2', expires_in: 3600 },
        'GET 900/inventory': { products, sku_on_property: [100], price_on_property: [], quantity_on_property: [] },
        'GET listings/900': { state },
        'PUT 900/inventory': {},
        'PATCH shops/5/listings/900': {},
      },
      { ...KEYS, ...more },
    );
  const put = (s: ReturnType<typeof shop>) =>
    s.sent('PUT', 'inventory').map(c => {
      const body = c.json as { products: { sku: string; offerings: { quantity: number; price: number }[] }[] };
      return body.products.map(p => [p.sku, p.offerings[0].quantity, p.offerings[0].price]);
    });
  const states = (s: ReturnType<typeof shop>) => s.sent('PATCH', 'listings').map(c => c.form?.state);

  it('changes one size and leaves the others as they are; keeps the new login token', async () => {
    const saveSecrets = jest.fn().mockResolvedValue(undefined);
    const s = etsyShop([product('S', 4), product('M', 6)], 'active', { saveSecrets });
    await etsy.updateStock(s.context, 'M', 3, LISTING);
    await etsy.updatePrice(s.context, 'M', 160_000, null, LISTING); // ₹1,600 at ₹80 for a dollar
    expect(put(s)).toEqual([
      [
        ['S', 4, 25],
        ['M', 3, 25],
      ],
      [
        ['S', 4, 25],
        ['M', 6, 20],
      ],
    ]);
    const body = s.sent('PUT', '')[0].json as { products: object[] };
    expect(body).toMatchObject({ quantity_on_property: [100], sku_on_property: [100] });
    // Etsy refuses its own extra fields.
    expect(JSON.stringify(body)).not.toMatch(/product_id|offering_id|is_deleted|scale_name/);
    expect(saveSecrets).toHaveBeenCalledWith({ refreshToken: 'r2' });
  });

  it('takes the listing off sale with the last piece, and brings it back with only what came in', async () => {
    const last = etsyShop([product('S', 0), product('M', 1)]);
    await etsy.updateStock(last.context, 'M', 0, LISTING);
    expect([put(last), states(last)]).toEqual([[], ['inactive']]);

    const back = etsyShop([product('S', 0), product('M', 1)], 'inactive');
    await etsy.updateStock(back.context, 'S', 5, { ...LISTING, paused: true });
    expect(put(back)).toEqual([
      [
        ['S', 5, 25],
        ['M', 0, 25],
      ],
    ]);
    expect(states(back)).toEqual(['active']);
  });

  it('does not take a new price for sent when Etsy has no piece left and would keep the old one', async () => {
    const s = etsyShop([product('S', 0), product('M', 0)]);
    await expect(etsy.updatePrice(s.context, 'M', 160_000, null, LISTING)).rejects.toMatchObject({
      kind: 'invalid',
      message: expect.stringContaining('in stock') as string,
    });
    expect([put(s), states(s)]).toEqual([[], []]);
  });

  it('says what is missing: the listing number, the SKU there, the rate, the login', async () => {
    const { context } = etsyShop([product('S', 4)]);
    const update = (more: Partial<AdapterContext>, sku = 'S', listing = LISTING) =>
      etsy.updatePrice({ ...context, ...more }, sku, 100, null, listing);
    await expect(update({}, 'S', { ...LISTING, channelListingId: null })).rejects.toThrow('listing number');
    await expect(update({}, 'S', { ...LISTING, channelListingId: '900/../1' })).rejects.toThrow('listing number');
    await expect(update({}, 'XL')).rejects.toThrow('does not have this SKU');
    await expect(update({ config: { keystring: 'key' } })).rejects.toThrow('how many rupees one USD is');
    await expect(update({ secrets: { sharedSecret: 's' } })).rejects.toMatchObject({ kind: 'access' });
  });

  it('brings paid and cancelled orders in rupees', async () => {
    const receipt = (receipt_id: number, more: object) => ({
      ...{ receipt_id, created_timestamp: 1_766_000_000, name: 'Ann', state: 'CA', zip: '94016' },
      transactions: [{ sku: 'S', title: 'Shirt', quantity: 2, price: usd(1250), expected_ship_date: 1_766_100_000 }],
      ...more,
    });
    const { context } = shop(
      {
        'POST oauth/token': { access_token: 't', refresh_token: 'r2', expires_in: 3600 },
        'GET receipts': {
          results: [
            receipt(1, { status: 'Paid', is_paid: true }),
            receipt(2, { status: 'Open', is_paid: false }),
            receipt(3, { status: 'Canceled', is_paid: true }),
            receipt(4, { status: 'Completed', is_paid: true, is_shipped: true }),
          ],
        },
      },
      KEYS,
    );
    const { orders } = await etsy.pullOrders(context, new Date(Date.now() - HOUR));
    expect(orders.map(o => [o.orderId, o.status])).toEqual([
      ['1', 'new'],
      ['3', 'cancelled'],
      ['4', 'shipped'],
    ]);
    expect(orders[0]).toMatchObject({
      dispatchBy: new Date(1_766_100_000_000),
      items: [{ sku: 'S', qty: 2, pricePaise: 100_000 }],
    });
  });
});
