import type { IncomingOrder } from '../../orders/incoming-order';
import { AdapterError, type AdapterContext, type AdapterErrorKind, type SellerAdapter } from '../adapter';

const FAILURES: Record<AdapterErrorKind, string> = {
  temporary: 'Practice: the marketplace is busy. Artha tries again by itself.',
  invalid: 'Practice: the marketplace refuses this value.',
  access: 'Practice: the marketplace does not accept the keys.',
};
const BUYERS = [
  { buyerName: 'Practice buyer', buyerState: 'Gujarat', buyerPincode: '380001' },
  { buyerName: 'Practice buyer', buyerState: 'Maharashtra', buyerPincode: '411001' },
];

function failIfAsked(ctx: AdapterContext, only?: AdapterErrorKind): void {
  const kind = ctx.config.fail as AdapterErrorKind | undefined;
  if (kind && (!only || kind === only)) throw new AdapterError(FAILURES[kind], kind);
}

/** For trying stock sync, retries and orders on any marketplace, without an account there. */
export const sandbox: SellerAdapter = {
  id: 'sandbox',
  label: 'Practice (nothing is sent)',
  platformIds: null,
  unproven: false,
  docsUrl: null,
  howToGetAccess:
    'You need no account. Artha acts as if it sends your stock and prices. Practice orders take real stock from your catalog: cancel them to get it back.',
  configFields: [
    {
      key: 'orders',
      label: 'Example orders',
      help: 'Made once from your own products, with numbers that start with TEST.',
      optional: true,
      options: ['1', '3', '5'].map(n => ({ value: n, label: n })),
    },
    {
      key: 'fail',
      label: 'Act as if it fails',
      help: 'To see how Artha tries again and what stops.',
      optional: true,
      options: [
        { value: 'temporary', label: 'Busy: try again later' },
        { value: 'invalid', label: 'Refuses the value' },
        { value: 'access', label: 'Wrong keys' },
      ],
    },
  ],
  secretFields: [],
  capabilities: ['updateStock', 'updatePrice', 'pullOrders'],

  healthCheck: ctx => Promise.resolve().then(() => failIfAsked(ctx, 'access')),
  updateStock: ctx => Promise.resolve().then(() => failIfAsked(ctx)),
  updatePrice: ctx => Promise.resolve().then(() => failIfAsked(ctx)),

  async pullOrders(ctx) {
    failIfAsked(ctx);
    const until = new Date();
    const count = Number(ctx.config.orders ?? 0);
    const skus = count ? await ctx.someSkus(count) : [];
    if (!skus.length) return { orders: [], until };
    // The same numbers each time, so reading again does not take stock again.
    const orders = Array.from({ length: count }, (_, i): IncomingOrder => {
      const { sku, name, pricePaise } = skus[i % skus.length];
      return {
        orderId: `TEST-${ctx.connectionId.slice(0, 8)}-${i + 1}`,
        status: 'new',
        rawStatus: 'Practice order',
        orderedAt: until,
        ...BUYERS[i % BUYERS.length],
        items: [{ sku, name, qty: 1, pricePaise }],
      };
    });
    return { orders, until };
  },
};
