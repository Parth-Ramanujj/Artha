import { localDay } from '../../growth/growth-rules';
import type { OrderStatus, SettlementState } from '../entities/seller-order.entity';
import type { Zone } from '../seller-rules';
import { stateOf } from './india-states';

/** The platformId of a sale the seller wrote down: his own shop, a phone call, WhatsApp. */
export const DIRECT = 'direct';
/** The platformId of an order of the business's own Shopify store. It is managed in Shopify, so here it is read-only. */
export const SHOPIFY = 'shopify';
/** No marketplace in between: no fees, and no payment to check. */
export const OWN_SALES: readonly string[] = [DIRECT, SHOPIFY];
export const IN_SHOPIFY = 'This order is from your own Shopify store. Manage it in Shopify.';

/** Not handed to the courier yet: can be cancelled, and has a time to be handed over by. */
export const OPEN_STATUSES = ['new', 'accepted', 'packed'] as const satisfies readonly OrderStatus[];
/** An order only moves to the right; the other three statuses end it. */
export const STEPS = [...OPEN_STATUSES, 'shipped', 'delivered'] as const satisfies readonly OrderStatus[];
export type Step = (typeof STEPS)[number];
export const LEFT_STATUSES = ['shipped', 'delivered', 'returned', 'rto'] as const satisfies readonly OrderStatus[];

const stepOf = (status: OrderStatus) => (STEPS as readonly OrderStatus[]).indexOf(status);
export const isOpen = (status: OrderStatus) => (OPEN_STATUSES as readonly OrderStatus[]).includes(status);
/** Cancelled, returned or RTO. */
export const isEnded = (status: OrderStatus) => stepOf(status) < 0;
export const isAhead = (to: OrderStatus, from: OrderStatus) => !isEnded(from) && stepOf(to) > stepOf(from);

const STATUS_WORD: Record<OrderStatus, string> = {
  new: 'new',
  accepted: 'accepted',
  packed: 'packed',
  shipped: 'shipped',
  delivered: 'delivered',
  cancelled: 'cancelled',
  returned: 'returned',
  rto: 'returned to origin (RTO)',
};

/** Why the seller cannot move an order there; null: it can go. `awb` is the one it will have. */
export function moveProblem(from: OrderStatus, to: Step, awb: string | null): string | null {
  if (isEnded(from)) return `This order is ${STATUS_WORD[from]}. Its status cannot change any more.`;
  if (!isAhead(to, from)) return `This order is already ${STATUS_WORD[from]}. A status only moves forward.`;
  if (stepOf(to) >= stepOf('shipped') && !awb) return 'Add the tracking number (AWB) first. A shipped order needs one.';
  return null;
}

export function cancelProblem(status: OrderStatus): string | null {
  if (isOpen(status)) return null;
  return isEnded(status)
    ? `This order is already ${STATUS_WORD[status]}.`
    : `This order is already ${STATUS_WORD[status]}. Record a return or an RTO instead.`;
}

export const SLA_STATES = ['ok', 'at_risk', 'breached'] as const;
export type Sla = (typeof SLA_STATES)[number];
/** With less time than this left, the dispatch is at risk. */
export const AT_RISK_MS = 12 * 60 * 60_000;

/** null: the order is not open, so nothing has to be handed over. */
export function slaOf(order: { status: OrderStatus; dispatchBy: Date }, now: Date): Sla | null {
  if (!isOpen(order.status)) return null;
  const left = order.dispatchBy.getTime() - now.getTime();
  return left < 0 ? 'breached' : left < AT_RISK_MS ? 'at_risk' : 'ok';
}

const INDIA = 'Asia/Kolkata';
/** YYYY-MM-DD in India. */
export const indianDay = (at: Date) => localDay(INDIA, at).date;

/** "26-27" from 1 April 2026 to 31 March 2027, Indian time. */
export function financialYear(at: Date): string {
  const [year, month] = indianDay(at).split('-').map(Number);
  const start = month >= 4 ? year : year - 1;
  return [start, start + 1].map(y => String(y % 100).padStart(2, '0')).join('-');
}

/** GST allows 16 characters: room for 999,999 invoices a year. */
export const invoiceNumber = (year: string, serial: number) => `INV/${year}/${String(serial).padStart(5, '0')}`;

export interface TaxSplit {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/** The parts always add up to the price. CGST and SGST must be equal, so an odd paisa goes to the taxable value. */
export function splitTax(totalPaise: number, gstRate: number, sameState: boolean): TaxSplit {
  const tax = totalPaise - Math.round(totalPaise / (1 + gstRate / 100));
  if (!sameState) return { taxablePaise: totalPaise - tax, cgstPaise: 0, sgstPaise: 0, igstPaise: tax };
  const half = Math.round(tax / 2);
  return { taxablePaise: totalPaise - 2 * half, cgstPaise: half, sgstPaise: half, igstPaise: 0 };
}

/** Whether the marketplace paid what it should; a difference up to `tolerancePaise` is fine. */
export function reconcile(expectedPaise: number, settledPaise: number, tolerancePaise: number): SettlementState {
  const difference = settledPaise - expectedPaise;
  return Math.abs(difference) <= tolerancePaise ? 'matched' : difference < 0 ? 'short' : 'over';
}

interface Place {
  pincode: string | null;
  state: string | null;
}
const PINCODE = /^[1-9]\d{5}$/;

/** How far the parcel goes. `usual` when an address is not known well enough. */
export function zoneOf(pickup: Place | undefined, buyer: Place, usual: Zone): Zone {
  if (!pickup) return usual;
  const [from, to] = [pickup.pincode ?? '', buyer.pincode ?? ''];
  if (PINCODE.test(from) && PINCODE.test(to) && from.slice(0, 3) === to.slice(0, 3)) return 'local';
  const [fromState, toState] = [stateOf(pickup.state), stateOf(buyer.state)];
  if (!fromState || !toState) return usual;
  return fromState.code === toState.code ? 'regional' : 'national';
}
