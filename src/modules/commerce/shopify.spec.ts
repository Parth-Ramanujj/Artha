import { createHmac } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import * as shopifyApi from './shopify.api';
import { normalizeShopDomain, parseCheckout, parseOrder, renderRecovery, shopifyHmacValid } from './shopify.api';
import { ShopifyWebhookController } from './shopify.controller';
import { ShopifyService } from './shopify.service';
import type { ShopifyCheckout, ShopifyStore } from './entities/shopify.entity';
import { EngineType } from '../session/entities/session.entity';

describe('Shopify helpers', () => {
  it('normalises the store address', () => {
    expect(normalizeShopDomain('My-Shop')).toBe('my-shop.myshopify.com');
    expect(normalizeShopDomain('https://my-shop.myshopify.com/admin/products')).toBe('my-shop.myshopify.com');
    expect(normalizeShopDomain('evil.com/x')).toBeNull();
    expect(normalizeShopDomain('')).toBeNull();
  });

  it('checks the webhook signature against the raw body', () => {
    const body = Buffer.from('{"token":"t1"}');
    const sig = createHmac('sha256', 'secret').update(body).digest('base64');
    expect(shopifyHmacValid(body, sig, 'secret')).toBe(true);
    expect(shopifyHmacValid(body, sig, 'other')).toBe(false);
    expect(shopifyHmacValid(Buffer.from('{"token":"t2"}'), sig, 'secret')).toBe(false);
    expect(shopifyHmacValid(body, undefined, 'secret')).toBe(false);
  });

  it('finds the phone on the checkout, shipping or billing address and adds the country code', () => {
    const base = { token: 't', total_price: '421.88', currency: 'INR', abandoned_checkout_url: 'https://x/r' };
    expect(parseCheckout({ ...base, phone: '+1 (613) 555-0101' }, '91')?.phone).toBe('16135550101');
    expect(parseCheckout({ ...base, shipping_address: { phone: '98765 43210' } }, '91')?.phone).toBe('919876543210');
    expect(parseCheckout({ ...base, billing_address: { phone: '09876543210' } }, '91')?.phone).toBe('919876543210');
    expect(parseCheckout({ ...base }, '91')?.phone).toBeNull();
    expect(parseCheckout({ ...base, completed_at: '2026-11-23T10:00:00Z' }, '91')?.completed).toBe(true);
    expect(parseCheckout({ total_price: '1' }, '91')).toBeNull();
  });

  it('reads the price of one piece after discounts and with tax', () => {
    const line = { sku: ' A ', product_id: 9, title: 'Mug', quantity: 2, price: '100.00' };
    const items = (over: object, order: object = {}) =>
      parseOrder({ id: 1, line_items: [{ ...line, ...over }], ...order })?.items;
    expect(items({ discount_allocations: [{ amount: '10.00' }, { amount: '20.00' }] })).toEqual([
      { sku: 'A', productId: '9', name: 'Mug', qty: 2, price: 85 },
    ]);
    expect(items({ tax_lines: [{ price: '36.00' }] })?.[0].price).toBe(100);
    expect(items({ tax_lines: [{ price: '36.00' }] }, { taxes_included: false })?.[0].price).toBe(118);
    expect(items({ quantity: 0 })).toEqual([]);
  });

  it('fills the template and drops the discount line when there is no code', () => {
    const t = 'Hi {{first_name}}, {{total}}: {{checkout_url}}\nUse code {{discount_code}}!';
    const v = { firstName: 'Asha', checkoutUrl: 'https://x/r', total: 'INR 10.00' };
    expect(renderRecovery(t, { ...v, discountCode: 'SAVE5' })).toBe('Hi Asha, INR 10.00: https://x/r\nUse code SAVE5!');
    expect(renderRecovery(t, { ...v, discountCode: '' })).toBe('Hi Asha, INR 10.00: https://x/r');
    expect(renderRecovery('Hi {{first_name}}', { ...v, firstName: null, discountCode: '' })).toBe('Hi there');
  });
});

describe('Cart recovery', () => {
  const secret = 'shh';
  const store = {
    id: 's1',
    businessId: 'b1',
    shopDomain: 'my-shop.myshopify.com',
    clientSecret: secret,
    recoveryEnabled: true,
    recoveryDelayMinutes: 30,
    discountCode: 'BACK10',
    messageTemplate: 'Hi {{first_name}} {{checkout_url}} {{discount_code}}',
    sessionId: 'sess-1',
    defaultCountryCode: '91',
    recoveryCooldownHours: 24,
    quietHoursEnabled: false,
    quietStart: '21:00',
    quietEnd: '09:00',
    timezone: 'Asia/Kolkata',
    metaTemplate: null,
  } as unknown as ShopifyStore;

  function setup(overrides: Partial<ShopifyStore> = {}, engineType: EngineType = EngineType.BAILEYS) {
    const activeStore: ShopifyStore = { ...store, ...overrides };
    const rows: ShopifyCheckout[] = [];
    const match = (where: Record<string, unknown>) => (r: ShopifyCheckout) =>
      Object.entries(where).every(([k, v]) => {
        const val = (r as unknown as Record<string, unknown>)[k];
        if (v && typeof v === 'object' && '_type' in v) {
          const op = v as { _type: string; _value: unknown };
          if (op._type === 'in' && Array.isArray(op._value)) return op._value.includes(val);
          if (op._type === 'not') return val !== op._value;
          if (op._type === 'moreThan' && val instanceof Date && op._value instanceof Date) {
            return val.getTime() > op._value.getTime();
          }
          if (op._type === 'lessThanOrEqual' && val instanceof Date && op._value instanceof Date) {
            return val.getTime() <= op._value.getTime();
          }
        }
        return val === v;
      });
    const checkouts = {
      findOne: jest.fn(({ where }: { where: Record<string, unknown> }) =>
        Promise.resolve(rows.find(match(where)) ?? null),
      ),
      find: jest.fn((opts?: { where?: Record<string, unknown> }) => {
        if (opts?.where) return Promise.resolve(rows.filter(match(opts.where)));
        return Promise.resolve(rows.filter(r => r.status === 'waiting' && r.sendAt && r.sendAt <= new Date()));
      }),
      count: jest.fn((opts?: { where?: Record<string, unknown> }) =>
        Promise.resolve(opts?.where ? rows.filter(match(opts.where)).length : rows.length),
      ),
      create: (v: Partial<ShopifyCheckout>) => ({ ...v }) as ShopifyCheckout,
      save: jest.fn((v: ShopifyCheckout) => {
        if (!v.id) {
          v.id = `c${rows.length + 1}`;
          rows.push(v);
        } else
          Object.assign(
            rows.find(r => r.id === v.id)!,
            v,
          );
        return Promise.resolve(v);
      }),
      update: jest.fn((where: string | Record<string, unknown>, patch: Partial<ShopifyCheckout>) => {
        const hits = rows.filter(typeof where === 'string' ? r => r.id === where : match(where));
        hits.forEach(r => Object.assign(r, patch));
        return Promise.resolve({ affected: hits.length });
      }),
    };
    const qb = { addSelect: () => qb, where: () => qb, getOne: () => Promise.resolve(activeStore) };
    const stores = {
      createQueryBuilder: () => qb,
      findOne: jest.fn(() => Promise.resolve(activeStore)),
      update: jest.fn((_id: string, patch: Partial<ShopifyStore>) => {
        Object.assign(activeStore, patch);
        return Promise.resolve({ affected: 1 });
      }),
    };
    const sessions = {
      findOne: jest.fn(() => Promise.resolve({ id: 'sess-1', businessId: 'b1', engineType })),
    };
    const messages = {
      sendText: jest.fn().mockResolvedValue({}),
      sendTemplate: jest.fn().mockResolvedValue({}),
    };
    const campaigns = {
      isOptedOut: jest.fn().mockResolvedValue(false),
    };
    const service = new ShopifyService(
      stores as never,
      checkouts as never,
      {} as never,
      sessions as never,
      messages as never,
      campaigns as never,
    );
    const deliver = (topic: string, payload: unknown) => {
      const raw = Buffer.from(JSON.stringify(payload));
      return service.handleWebhook(
        activeStore.shopDomain,
        topic,
        raw,
        createHmac('sha256', secret).update(raw).digest('base64'),
      );
    };
    const send = (topic: string, payload: unknown) => deliver(topic, payload);
    return { service, rows, messages, campaigns, activeStore, stores, deliver: send };
  }

  const checkout = (over: Record<string, unknown> = {}) => ({
    token: 'tok1',
    phone: '+919876543210',
    customer: { first_name: 'Asha' },
    abandoned_checkout_url: 'https://my-shop.myshopify.com/recover/1',
    total_price: '499.00',
    currency: 'INR',
    completed_at: null,
    updated_at: new Date(Date.now() - 40 * 60_000).toISOString(),
    ...over,
  });

  it('refuses a webhook with a bad signature', async () => {
    const { service, rows } = setup();
    expect(await service.handleWebhook(store.shopDomain, 'checkouts/create', Buffer.from('{}'), 'bad')).toBe(false);
    expect(rows).toHaveLength(0);
  });

  it('sends one reminder after the delay, and counts the order as recovered', async () => {
    const { service, rows, messages, deliver } = setup();
    await deliver('checkouts/create', checkout());
    expect(rows[0]).toMatchObject({ status: 'waiting', phone: '919876543210', firstName: 'Asha' });

    await service.tick();
    await service.tick();
    expect(messages.sendText).toHaveBeenCalledTimes(1);
    expect(messages.sendText).toHaveBeenCalledWith('sess-1', {
      chatId: '919876543210@c.us',
      text: 'Hi Asha https://my-shop.myshopify.com/recover/1 BACK10',
    });
    expect(rows[0].status).toBe('sent');

    await deliver('orders/create', { checkout_token: 'tok1', total_price: '499.00' });
    expect(rows[0]).toMatchObject({ status: 'recovered', orderTotal: 499 });
  });

  it('announces each order for the Seller Hub, and leaves test orders out', async () => {
    const { service, rows, deliver } = setup();
    const heard = jest.fn();
    service.ordered.subscribe(heard);
    await deliver('checkouts/create', checkout());
    await deliver('orders/create', { id: 1, name: '#1', checkout_token: 'tok1', line_items: 'broken' });
    await deliver('orders/create', { id: 2, test: true });
    expect(heard.mock.calls).toEqual([
      [{ businessId: 'b1', order: expect.objectContaining({ id: '1', items: [] }) as unknown }],
    ]);
    expect(rows[0].status).toBe('purchased');
  });

  it('does not message customers who bought before the delay', async () => {
    const { service, rows, messages, deliver } = setup();
    await deliver('checkouts/create', checkout({ updated_at: new Date().toISOString() }));
    await deliver('orders/create', { checkout_token: 'tok1', total_price: '499.00' });
    expect(rows[0].status).toBe('purchased');
    await service.tick();
    expect(messages.sendText).not.toHaveBeenCalled();
  });

  it('skips checkouts without a phone or link, and marks a permanent refusal failed without retry', async () => {
    const { service, rows, messages, deliver } = setup();
    await deliver('checkouts/create', checkout({ token: 'a', phone: null }));
    await deliver('checkouts/create', checkout({ token: 'b', abandoned_checkout_url: null }));
    expect(rows.map(r => r.status)).toEqual(['skipped', 'skipped']);

    messages.sendText.mockRejectedValueOnce(new Error('Graph API error 131047: Re-engagement message'));
    await deliver('checkouts/create', checkout({ token: 'c' }));
    await service.tick();
    expect(rows[2]).toMatchObject({ status: 'failed', error: 'Graph API error 131047: Re-engagement message' });
  });

  it('retries transient offline errors after backoff and delivers once reconnected', async () => {
    const { service, rows, messages, deliver } = setup();
    messages.sendText.mockRejectedValueOnce(new Error('Session not connected')).mockResolvedValueOnce({});
    const t0 = new Date('2026-12-21T06:00:00Z'); // 11:30 IST (outside quiet hours)
    await deliver(
      'checkouts/create',
      checkout({ token: 'retry1', updated_at: new Date(t0.getTime() - 40 * 60_000).toISOString() }),
    );
    await service.tick(t0);
    expect(rows[0]).toMatchObject({ status: 'waiting', attempts: 1, error: 'Session not connected' });
    expect(rows[0].sendAt!.getTime()).toBeGreaterThan(t0.getTime());

    // Simulate due time reached after reconnect
    rows[0].sendAt = new Date(t0.getTime() + 5 * 60_000);
    await service.tick(new Date(t0.getTime() + 6 * 60_000));
    expect(messages.sendText).toHaveBeenCalledTimes(2);
    expect(rows[0].status).toBe('sent');
  });

  it('skips opted-out numbers and enforces per-phone cooldown (COMP-01)', async () => {
    const { service, rows, messages, campaigns, deliver } = setup();
    campaigns.isOptedOut.mockResolvedValueOnce(true);
    await deliver('checkouts/create', checkout({ token: 'opt', phone: '+919876500002' }));
    await deliver('checkouts/create', checkout({ token: 'c1', phone: '+919876500003' }));
    await deliver('checkouts/create', checkout({ token: 'c2', phone: '+919876500003' }));

    await service.tick();
    expect(rows[0]).toMatchObject({ token: 'opt', status: 'skipped', error: 'Customer opted out' });
    expect(rows[1]).toMatchObject({ token: 'c1', status: 'sent' });
    expect(rows[2]).toMatchObject({ token: 'c2', status: 'skipped', error: 'Already reminded within 24h' });
    expect(messages.sendText).toHaveBeenCalledTimes(1);
  });

  it('defers reminders during quiet hours until morning and sends after quietEnd', async () => {
    const { service, rows, messages, deliver } = setup({
      quietHoursEnabled: true,
      quietStart: '21:00',
      quietEnd: '09:00',
      timezone: 'Asia/Kolkata',
    });
    // 22:00 IST = 16:30 UTC
    const night = new Date('2026-12-21T16:30:00Z');
    await deliver(
      'checkouts/create',
      checkout({ token: 'q1', updated_at: new Date(night.getTime() - 40 * 60_000).toISOString() }),
    );
    await service.tick(night);
    expect(messages.sendText).not.toHaveBeenCalled();
    expect(rows[0].status).toBe('waiting');
    expect(rows[0].sendAt!.getTime()).toBeGreaterThan(night.getTime());

    // 09:05 IST next day = 03:35 UTC next day
    const morning = new Date('2026-12-22T03:35:00Z');
    rows[0].sendAt = new Date('2026-12-22T03:31:00Z');
    await service.tick(morning);
    expect(messages.sendText).toHaveBeenCalledTimes(1);
    expect(rows[0].status).toBe('sent');
  });

  it('requires an approved Meta template on Cloud API numbers and sends via sendTemplate (REL-02)', async () => {
    const { service, rows, messages, deliver } = setup({ metaTemplate: null }, EngineType.CLOUD_API);
    await expect(service.saveRecovery('b1', { enabled: true })).rejects.toThrow('approved Meta template');

    await service.saveRecovery('b1', {
      enabled: true,
      metaTemplate: {
        name: 'cart_reminder',
        language: 'en_US',
        bodyParams: ['{{first_name}}', '{{total}}', '{{checkout_url}}'],
      },
    });

    await deliver('checkouts/create', checkout({ token: 'cloud1' }));
    await service.tick();
    expect(messages.sendText).not.toHaveBeenCalled();
    expect(messages.sendTemplate).toHaveBeenCalledWith(
      'sess-1',
      expect.objectContaining({
        chatId: '919876543210@c.us',
        templateName: 'cart_reminder',
        language: 'en_US',
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Asha' },
              { type: 'text', text: 'INR 499.00' },
              { type: 'text', text: 'https://my-shop.myshopify.com/recover/1' },
            ],
          },
        ],
      }),
    );
    expect(rows[0].status).toBe('sent');
  });

  it('sends plain text from a non-official number even when a Meta template is saved', async () => {
    const { service, messages, deliver } = setup({
      metaTemplate: { name: 'cart_reminder', language: 'en_US', bodyParams: ['{{first_name}}'] },
    });
    await deliver('checkouts/create', checkout({ token: 'web1' }));
    await service.tick();
    expect(messages.sendTemplate).not.toHaveBeenCalled();
    expect(messages.sendText).toHaveBeenCalledTimes(1);
  });

  it('records out-of-order orders/create as purchased so a late checkouts/create never sends a reminder (REL-03)', async () => {
    const { service, rows, messages, deliver } = setup();
    await deliver('orders/create', {
      checkout_token: 'early-ord',
      total_price: '799.00',
      currency: 'INR',
      phone: '+919876543210',
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('purchased');

    await deliver('checkouts/create', checkout({ token: 'early-ord' }));
    await service.tick();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('purchased');
    expect(messages.sendText).not.toHaveBeenCalled();
  });

  it('keeps recoveredRevenue in the store currency and breaks out totals in recoveredByCurrency (FUNC-11)', async () => {
    const { service, rows } = setup();
    rows.push(
      {
        id: 'c1',
        businessId: 'b1',
        status: 'recovered',
        orderTotal: 1499,
        currency: 'INR',
        updatedAt: new Date(),
      } as ShopifyCheckout,
      {
        id: 'c2',
        businessId: 'b1',
        status: 'recovered',
        orderTotal: 20,
        currency: 'USD',
        updatedAt: new Date(),
      } as ShopifyCheckout,
    );
    const overview = await service.overview('b1');
    expect(overview.connected).toBe(true);
    if (overview.connected) {
      expect(overview.stats.recovered).toBe(2);
      expect(overview.stats.recoveredRevenue).toBe(1499);
      expect(overview.stats.recoveredByCurrency).toEqual({ INR: 1499, USD: 20 });
    }
  });

  it('preserves existing legacyToken unless clearAccessToken is true (FUNC-12)', async () => {
    const { service, activeStore, stores } = setup({
      clientId: 'cid',
      legacyToken: 'shpat_old',
    });
    const save = jest.fn((v: ShopifyStore) => {
      Object.assign(activeStore, v);
      return Promise.resolve(v);
    });
    const tokSpy = jest
      .spyOn(shopifyApi, 'shopifyClientToken')
      .mockResolvedValue({ token: 'shpat_new', expiresAt: Date.now() + 3600_000 });
    const gqlSpy = jest
      .spyOn(shopifyApi, 'shopifyGraphql')
      .mockResolvedValue({ shop: { name: 'My Shop', currencyCode: 'INR' } });
    (stores as Record<string, unknown>).create = jest.fn((v: unknown) => v);
    (stores as Record<string, unknown>).save = save;

    try {
      await service.connect('b1', { shopDomain: 'my-shop.myshopify.com', clientId: 'cid' }, '');
      expect(activeStore.legacyToken).toBe('shpat_old');

      await service.connect('b1', { shopDomain: 'my-shop.myshopify.com', clientId: 'cid', clearAccessToken: true }, '');
      expect(activeStore.legacyToken).toBeNull();
    } finally {
      tokSpy.mockRestore();
      gqlSpy.mockRestore();
    }
  });

  it('truncates oversized customer firstName from Shopify checkouts to 100 chars (API-01)', async () => {
    const { rows, deliver } = setup();
    await deliver('checkouts/create', {
      ...checkout({ token: 'long1' }),
      customer: { first_name: 'A'.repeat(150) },
    });
    expect(rows[0].firstName).toHaveLength(100);
  });
});

describe('ShopifyWebhookController', () => {
  it('rejects bad signatures with 401 and deduplicates repeated webhook delivery ids', async () => {
    const handleWebhook = jest.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
    const ctrl = new ShopifyWebhookController({ handleWebhook } as never);
    const req = { rawBody: Buffer.from('{}') } as never;

    await expect(ctrl.receive(req, 'my-shop.myshopify.com', 'checkouts/create', 'bad', 'w-1')).rejects.toThrow(
      UnauthorizedException,
    );

    await expect(ctrl.receive(req, 'my-shop.myshopify.com', 'checkouts/create', 'good', 'w-2')).resolves.toEqual({
      ok: true,
    });
    await expect(ctrl.receive(req, 'my-shop.myshopify.com', 'checkouts/create', 'good', 'w-2')).resolves.toEqual({
      ok: true,
    });
    expect(handleWebhook).toHaveBeenCalledTimes(2);
  });
});

describe('Shopify disconnect cleanup', () => {
  it('best-effort unsubscribes Artha webhooks at Shopify before deleting the local store', async () => {
    const stores = {
      createQueryBuilder: () => ({
        addSelect() {
          return this;
        },
        where() {
          return this;
        },
        getOne: () =>
          Promise.resolve({
            id: 's1',
            businessId: 'b1',
            shopDomain: 'my-shop.myshopify.com',
            clientId: 'cid',
            clientSecret: 'sec',
            legacyToken: 'shpat_tok',
          }),
      }),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const svc = new ShopifyService(stores as never, {} as never, {} as never, {} as never, {} as never, {} as never);
    const gqlSpy = jest
      .spyOn(shopifyApi, 'shopifyGraphql')
      .mockResolvedValueOnce({
        webhookSubscriptions: {
          nodes: [
            {
              id: 'gid://shopify/WebhookSubscription/1',
              endpoint: { callbackUrl: 'https://api.example/api/commerce/shopify/webhook' },
            },
            { id: 'gid://shopify/WebhookSubscription/2', endpoint: { callbackUrl: 'https://other.example/hook' } },
          ],
        },
      })
      .mockResolvedValueOnce({
        webhookSubscriptionDelete: { deletedWebhookSubscriptionId: 'gid://shopify/WebhookSubscription/1' },
      });
    try {
      await svc.disconnect('b1');
      expect(gqlSpy).toHaveBeenCalledTimes(2);
      expect(stores.delete).toHaveBeenCalledWith('s1');
    } finally {
      gqlSpy.mockRestore();
    }
  });
});
