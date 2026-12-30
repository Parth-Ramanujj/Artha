import type { Repository } from 'typeorm';
import type { SellerOrder } from '../entities/seller-order.entity';
import type { SellerPlatform } from '../entities/seller-platform.entity';
import type { NewAlert } from '../insights/seller-alerts.service';
import { slaOf } from './order-rules';

/** Only the newest 1,000 alerts of a business are kept. */
export const MOST_ALERTS = 1000;
/** An order that was due longer ago shows as late in the list, but raises no alert: often it is from an old file. */
export const LATE_ALERT_MS = 24 * 60 * 60_000;

type Alerted = Pick<SellerOrder, 'id' | 'platformId' | 'orderId' | 'status' | 'dispatchBy'>;

export const platformNames = async (platforms: Repository<SellerPlatform>): Promise<Map<string, string>> =>
  new Map((await platforms.find({ select: { id: true, name: true } })).map(p => [p.id, p.name]));

/** "31 Dec, 10:30 am" in India. */
const time = (at: Date) =>
  at.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

export const orderName = (order: Pick<Alerted, 'orderId' | 'platformId'>, names: Map<string, string>) => {
  const platform = names.get(order.platformId);
  return `Order ${order.orderId}${platform ? ` on ${platform}` : ''}`;
};

export function orderLink(orderId: string): string {
  const link = `orders?q=${encodeURIComponent(orderId)}`;
  return link.length <= 200 ? link : 'orders';
}

export const newOrderAlert = (order: Alerted, names: Map<string, string>): NewAlert => ({
  key: `new-order:${order.platformId}:${order.orderId}`,
  level: 'info',
  text: `New: ${orderName(order, names)}. Hand it over by ${time(order.dispatchBy)}.`,
  link: orderLink(order.orderId),
});

/** null: there is enough time, or nothing to hand over. */
export function dispatchAlert(order: Alerted, names: Map<string, string>, now: Date): NewAlert | null {
  const sla = slaOf(order, now);
  if (sla === 'at_risk')
    return {
      key: `dispatch-risk:${order.id}`,
      level: 'warning',
      text: `${orderName(order, names)} must be handed over by ${time(order.dispatchBy)}.`,
      link: orderLink(order.orderId),
    };
  if (sla !== 'breached' || now.getTime() - order.dispatchBy.getTime() > LATE_ALERT_MS) return null;
  return {
    key: `dispatch-late:${order.id}`,
    level: 'error',
    text: `${orderName(order, names)} is late: it had to be handed over by ${time(order.dispatchBy)}.`,
    link: orderLink(order.orderId),
  };
}
