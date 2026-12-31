import { DataSource } from 'typeorm';
import { Notification, NotificationType } from './entities/notification.entity';
import { NotificationService } from './notification.service';

describe('NotificationService ownership', () => {
  let ds: DataSource;
  let service: NotificationService;

  beforeEach(async () => {
    ds = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [Notification],
      synchronize: true,
    });
    await ds.initialize();
    service = new NotificationService(ds.getRepository(Notification), {
      getOrCreateDefaultBusiness: () => Promise.resolve({ id: 'default-biz' }),
    } as never);
  });
  afterEach(() => ds.destroy());

  const titles = async (businessId: string) => (await service.findAll(businessId)).map(n => n.title).sort();

  it('shows a key without a business the default business’s alerts, and nobody else’s', async () => {
    await service.notify('default-biz', NotificationType.SYSTEM, 'missed call');
    await service.notify('', NotificationType.SYSTEM, 'own reminder');
    const old = await ds
      .getRepository(Notification)
      .save({ businessId: '', type: NotificationType.SYSTEM, title: 'old' });
    const other = await service.notify('biz-b', NotificationType.SYSTEM, 'private to B');

    expect(await titles('')).toEqual(['missed call', 'old', 'own reminder']);
    expect(await titles('default-biz')).toEqual(['missed call', 'own reminder']);
    expect(await titles('biz-b')).toEqual(['private to B']);
    expect(await service.getUnreadCount('')).toBe(3);

    await service.markAsRead(old.id, '');
    await expect(service.markAsRead(other.id, '')).rejects.toThrow('Not authorized');
    await expect(service.delete(old.id, 'biz-b')).rejects.toThrow('Not authorized');
    await service.markAllRead('');
    expect(await service.getUnreadCount('')).toBe(0);
    expect(await service.getUnreadCount('biz-b')).toBe(1);

    await service.deleteAll('');
    expect(await titles('')).toEqual([]);
    expect(await titles('biz-b')).toEqual(['private to B']);
  });

  it('hides alerts about other numbers from a key limited to some', async () => {
    const mine = await service.notify('biz', NotificationType.SYSTEM, 'mine', '', { sessionId: 'num-1' });
    const other = await service.notify('biz', NotificationType.SYSTEM, 'other', '', { sessionId: 'num-2' });
    await service.notify('biz', NotificationType.SYSTEM, 'general', '', { source: 'campaign' });
    await service.notify('biz', NotificationType.SYSTEM, 'no data');
    const numbers = ['num-1'];

    const seen = (await service.findAll('biz', { numbers })).map(n => n.title).sort();
    expect(seen).toEqual(['general', 'mine', 'no data']);
    expect(await service.getUnreadCount('biz', numbers)).toBe(3);
    await expect(service.markAsRead(other.id, 'biz', numbers)).rejects.toThrow('Not authorized');
    await expect(service.delete(other.id, 'biz', numbers)).rejects.toThrow('Not authorized');
    await service.markAsRead(mine.id, 'biz', numbers);
    await service.markAllRead('biz', numbers);
    expect(await service.getUnreadCount('biz')).toBe(1);
    await service.deleteAll('biz', numbers);
    expect((await service.findAll('biz')).map(n => n.title)).toEqual(['other']);
  });
});
