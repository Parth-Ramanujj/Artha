import { DataSource } from 'typeorm';
import type { NotificationService } from '../../conversation/notification.service';
import { SellerAlert } from '../entities/seller-alert.entity';
import type { SellerRole } from '../team/seller-roles';
import { SellerAlertsService } from './seller-alerts.service';

describe('SellerAlertsService', () => {
  let ds: DataSource;
  let service: SellerAlertsService;
  const notify = jest.fn();

  beforeEach(async () => {
    notify.mockReset();
    ds = await new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [SellerAlert],
      synchronize: true,
    }).initialize();
    service = new SellerAlertsService(ds.getRepository(SellerAlert), { notify } as unknown as NotificationService);
  });
  afterEach(() => ds.destroy());

  const order = (n: number) => ({
    key: `new-order:${n}`,
    level: 'info' as const,
    text: `Order ${n}`,
    link: `orders?q=${n}`,
  });

  it('raises each key once for each business, also when two come at the same time', async () => {
    const both = await Promise.all([service.raise('biz-a', [order(1), order(1)]), service.raise('biz-a', [order(1)])]);
    expect(both.flat()).toHaveLength(1);
    expect(await service.raise('biz-a', [order(1), order(2)])).toEqual([order(2)]);
    expect(await service.raise('biz-b', [order(1)])).toHaveLength(1);
    expect(notify.mock.calls.map(([to, , title, , data]: unknown[]) => [to, title, data])).toContainEqual([
      'biz-a',
      'Order 1',
      { level: 'info', link: '/seller-hub?tab=orders&q=1' },
    ]);
  });

  it('puts many alerts in one notification, and names the worst', async () => {
    const many = Array.from({ length: 600 }, (_, i) => order(i));
    await service.raise('biz-a', [...many, { key: 'x', level: 'error', text: 'Order 9 is late' }]);
    expect(await ds.getRepository(SellerAlert).count()).toBe(601);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]).toEqual(expect.arrayContaining(['Seller Hub: 601 new alerts', 'Order 9 is late']));
  });

  it('does not tell everyone who reads the bell what was paid', async () => {
    const short = (n: number) => ({ key: `short-payment:${n}`, level: 'error' as const, text: 'Paid Rs. 90.00' });
    const [alert] = await service.raise('biz-a', [short(0)]);
    expect(alert.text).toBe('Paid Rs. 90.00');
    await service.raise(
      'biz-a',
      Array.from({ length: 6 }, (_, i) => short(i + 1)),
    );
    expect(notify).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(notify.mock.calls)).not.toContain('90');
    expect(JSON.stringify(notify.mock.calls)).toContain('paid less than expected');
  });

  it('never stops the work that raised it', async () => {
    notify.mockRejectedValue(new Error('no database'));
    await expect(service.raise('biz-a', [order(1)])).resolves.toHaveLength(1);
  });

  it('shows a role only the alerts of its own tabs, and lets it mark only those as read', async () => {
    const alert = (key: string, link?: string) => ({ key, level: 'info' as const, text: key, link });
    await service.raise('biz-a', [
      alert('order', 'orders?sla=breached'),
      alert('stock-out', 'stock?q=S1'),
      alert('money', 'payments?state=short'),
      alert('short-payment:1', 'orders?q=OD1'),
      alert('paper', 'documents'),
      alert('sync', 'connections?jobs=dead'),
      alert('no link'),
    ]);
    await service.raise('biz-b', [alert('other business', 'orders')]);
    const seen = async (role: SellerRole) => {
      const { items, total, unread } = await service.list('biz-a', role);
      expect([total, unread]).toEqual([items.length, items.length]);
      return items.map(a => a.text).sort();
    };
    expect(await seen('warehouse')).toEqual(['order', 'stock-out']);
    expect(await seen('accountant')).toEqual(['money', 'order', 'paper', 'short-payment:1']);
    expect(await seen('manager')).toHaveLength(7);

    expect(await service.markRead('biz-a', 'warehouse')).toEqual({ unread: 0 });
    const left = await service.list('biz-a', 'owner', { unread: true });
    expect(left.items.map(a => a.text).sort()).toEqual(['money', 'no link', 'paper', 'short-payment:1', 'sync']);
    const [first] = left.items;
    const other = await ds.getRepository(SellerAlert).findOneByOrFail({ businessId: 'biz-b' });
    expect(await service.markRead('biz-a', 'owner', [first.id, other.id])).toEqual({ unread: 4 });
    expect(await service.unread('biz-b', 'owner')).toBe(1);
  });

  it('keeps the newest 1,000 of a business', async () => {
    await service.raise('biz-b', [order(1)]);
    await service.raise('biz-a', [order(1), order(2)]);
    await ds.getRepository(SellerAlert).update({ dedupeKey: 'new-order:1' }, { createdAt: new Date('2026-01-01') });
    await service.raise(
      'biz-a',
      Array.from({ length: 999 }, (_, i) => order(i + 3)),
    );
    expect(await ds.getRepository(SellerAlert).countBy({ businessId: 'biz-a' })).toBe(1000);
    expect(await service.has('biz-a', 'new-order:1')).toBe(false);
    expect(await service.has('biz-b', 'new-order:1')).toBe(true);
  });
});
