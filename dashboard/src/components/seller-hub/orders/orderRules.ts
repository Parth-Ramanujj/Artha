import type { TIME_LABEL } from './labels';
import type { NewReturn, Order, OrderColumns, OrderField, OrderStatus, ReturnReason } from './types';

/** The platformId of a sale the seller wrote down. */
export const DIRECT = 'direct';
/** The platformId of an order of the own Shopify store: only shown here, never changed. */
export const SHOPIFY = 'shopify';

/** An order only moves to the right. The API checks it again. */
export const STEPS = ['new', 'accepted', 'packed', 'shipped', 'delivered'] as const;
export type Step = (typeof STEPS)[number];

const stepOf = (status: OrderStatus) => (STEPS as readonly OrderStatus[]).indexOf(status);
/** Not cancelled, returned or RTO. */
export const isStep = (status: OrderStatus): status is Step => stepOf(status) >= 0;
export const canMove = (from: OrderStatus, to: Step) => isStep(from) && stepOf(to) > stepOf(from);
/** Has not left yet: can be cancelled. */
export const isOpen = (status: OrderStatus) => isStep(status) && stepOf(status) < stepOf('shipped');
/** Also an order the marketplace says came back, until somebody writes down why. */
export const canReturn = (order: Pick<Order, 'status' | 'returnRecord'>) =>
  !isOpen(order.status) && order.status !== 'cancelled' && !order.returnRecord;

export const piecesTaken = (order: Pick<Order, 'items'>) =>
  order.items.reduce((sum, item) => sum + item.taken.reduce((n, t) => n + t.qty, 0), 0);

/** "3 h left" or "Late by 2 days", as a key of TIME_LABEL and its number. */
export function timeLeft(dispatchBy: string, now: Date): { text: keyof typeof TIME_LABEL; n: number } {
  const ms = Date.parse(dispatchBy) - now.getTime();
  const late = ms < 0;
  const minutes = Math.floor(Math.abs(ms) / 60_000);
  if (minutes < 60) return { text: late ? 'lateMinutes' : 'minutes', n: minutes };
  if (minutes < 48 * 60) return { text: late ? 'lateHours' : 'hours', n: Math.floor(minutes / 60) };
  return { text: late ? 'lateDays' : 'days', n: Math.floor(minutes / (24 * 60)) };
}

const RTO_REASONS: ReturnReason[] = ['buyer_not_available', 'address_issue', 'refused_at_door', 'other'];
export const fitsKind = (reason: ReturnReason, kind: NewReturn['kind']) =>
  reason === 'other' || RTO_REASONS.includes(reason) === (kind === 'rto');

/** The API says where each field is; ColumnPicker wants the field of each column. */
export const fieldsOf = (headings: string[], columns: OrderColumns): (string | null)[] =>
  headings.map((_, at) => Object.entries(columns).find(([, column]) => column === at)?.[0] ?? null);
export const columnsOf = (fields: (string | null)[]): OrderColumns =>
  Object.fromEntries(fields.flatMap((field, at) => (field ? [[field as OrderField, at]] : [])));

/** Each problem once with its orders: a missing GSTIN blocks all of them in the same way. */
export function byProblem(blocked: { id: string; orderId: string; problems: string[] }[]) {
  const orders = new Map<string, { id: string; orderId: string }[]>();
  for (const { id, orderId, problems } of blocked)
    for (const problem of problems) orders.set(problem, [...(orders.get(problem) ?? []), { id, orderId }]);
  return [...orders].map(([problem, blockedOrders]) => ({ problem, orders: blockedOrders }));
}

/** The tab that solves a problem of a paper, read from the sentence of the API. null: it is solved in the order. */
export function fixLink(problem: string): { tab: 'profile' | 'catalog'; link: string } | null {
  if (problem.includes('in the business details')) return { tab: 'profile', link: 'profile' };
  const sku = / of (.+?) (?:in the catalog|is not known)/.exec(problem)?.[1];
  return sku ? { tab: 'catalog', link: `catalog?q=${encodeURIComponent(sku)}` } : null;
}
