import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ImportOrdersDto, ImportSettlementsDto, ListOrdersDto, SaleDto } from './seller-orders.dto';

/** The same settings as src/config/app-validation.ts. */
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});
const read = <T>(metatype: new () => T, value: object) =>
  pipe.transform(value, { type: 'body', metatype }) as Promise<T>;

describe('the form of an order file', () => {
  it('reads the columns from JSON, and "false" as false', async () => {
    const dto = await read(ImportOrdersDto, {
      platformId: 'flipkart',
      columns: '{"orderId":0,"sku":"3","price":null}',
      takeStock: 'false',
    });
    expect(dto).toMatchObject({ columns: { orderId: 0, sku: 3, price: null }, takeStock: false });
  });

  it.each([
    ['no JSON', '{orderId'],
    ['nothing', undefined],
    ['a list', '[]'],
    ['a number', '5'],
    ['no SKU', '{"orderId":0}'],
    ['a name for a position', '{"orderId":0,"sku":"SKU"}'],
    ['an empty position', '{"orderId":0,"sku":""}'],
    ['an unknown field', '{"orderId":0,"sku":1,"colour":2}'],
    ['a position below 0', '{"orderId":-1,"sku":1}'],
  ])('refuses %s', async (_what, columns) => {
    await expect(read(ImportOrdersDto, { platformId: 'flipkart', columns })).rejects.toThrow();
  });

  it('needs an amount for payments', async () => {
    await expect(read(ImportSettlementsDto, { platformId: 'flipkart', columns: '{"orderId":0}' })).rejects.toThrow();
    const dto = await read(ImportSettlementsDto, { platformId: 'flipkart', columns: '{"orderId":0,"amount":2}' });
    expect(dto.columns).toMatchObject({ amount: 2 });
  });
});

it('checks what a list and a sale are asked with', async () => {
  expect(await read(ListOrdersDto, { page: '2', sla: 'at_risk', from: '2026-12-30' })).toMatchObject({ page: 2 });
  for (const bad of [{ page: '0' }, { limit: '1000' }, { status: 'lost' }, { from: '2026-02-31' }, { businessId: 'b' }])
    await expect(read(ListOrdersDto, bad)).rejects.toThrow();
  const items = [{ sku: 'MUG', qty: 1 }];
  expect(await read(SaleDto, { items, buyerPincode: '' })).toMatchObject({ items });
  for (const bad of [{ items: [] }, { items, buyerPincode: '012345' }, { items: [{ sku: 'MUG', qty: 0 }] }])
    await expect(read(SaleDto, bad)).rejects.toThrow();
});
