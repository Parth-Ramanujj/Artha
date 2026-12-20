import { UnauthorizedException } from '@nestjs/common';
import { ShopifyWebhookController } from './shopify.controller';

describe('ShopifyWebhookController', () => {
  const body = Buffer.from('{}');
  const make = (accepted = true) => {
    const shopify = { handleWebhook: jest.fn().mockResolvedValue(accepted) };
    return { shopify, ctrl: new ShopifyWebhookController(shopify as never) };
  };
  const deliver = (ctrl: ShopifyWebhookController, id?: string) =>
    ctrl.receive({ rawBody: body } as never, 'shop.myshopify.com', 'orders/create', 'sig', id);

  it('refuses a delivery the service cannot verify, and does not remember its id', async () => {
    const { ctrl, shopify } = make(false);
    await expect(deliver(ctrl, 'w1')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(deliver(ctrl, 'w1')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(shopify.handleWebhook).toHaveBeenCalledTimes(2);
    expect(shopify.handleWebhook).toHaveBeenCalledWith('shop.myshopify.com', 'orders/create', body, 'sig');
  });

  it('handles a repeated delivery id once', async () => {
    const { ctrl, shopify } = make();
    await expect(deliver(ctrl, 'w1')).resolves.toEqual({ ok: true });
    await expect(deliver(ctrl, 'w1')).resolves.toEqual({ ok: true });
    await deliver(ctrl); // no id: always handled
    await deliver(ctrl);
    expect(shopify.handleWebhook).toHaveBeenCalledTimes(3);
  });

  it('remembers at most 5000 ids, forgetting the oldest first', async () => {
    const { ctrl, shopify } = make();
    for (let i = 0; i <= 5000; i++) await deliver(ctrl, `w${i}`);
    expect((ctrl as unknown as { seen: Set<string> }).seen.size).toBe(5000);
    shopify.handleWebhook.mockClear();
    await deliver(ctrl, 'w0'); // the oldest was dropped, so it is handled again
    await deliver(ctrl, 'w5000');
    expect(shopify.handleWebhook).toHaveBeenCalledTimes(1);
  });
});
