import type { OrderItem, PrintedSeller, SellerOrder } from '../entities/seller-order.entity';
import type { AddressKind, SellerProfile } from '../entities/seller-profile.entity';
import { isGstin } from '../seller-validators';
import { stateOf, stateOfGstin, type IndianState } from './india-states';
import { DIRECT, IN_SHOPIFY, SHOPIFY, splitTax, type TaxSplit } from './order-rules';

export const DOCUMENT_KINDS = ['invoice', 'label', 'manifest'] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

type Profile = Pick<SellerProfile, 'legalName' | 'brandName' | 'gstin' | 'addresses'> | null;

export interface InvoiceLine extends TaxSplit {
  sku: string;
  name: string;
  hsn: string;
  gstRate: number;
  qty: number;
  /** For one piece, GST included. */
  pricePaise: number;
  totalPaise: number;
}

export interface Invoice {
  id: string;
  orderId: string;
  platformId: string;
  invoiceNo: string;
  invoicedAt: Date;
  seller: PrintedSeller;
  orderedAt: Date;
  buyer: { name: string | null; state: string; stateCode: string; pincode: string | null };
  /** CGST and SGST; otherwise IGST. */
  sameState: boolean;
  lines: InvoiceLine[];
  totals: TaxSplit & { totalPaise: number };
  amountInWords: string;
}

export interface Label {
  id: string;
  orderId: string;
  platformId: string;
  buyer: { name: string | null; state: string | null; pincode: string | null };
  awb: string | null;
  courier: string | null;
  items: { sku: string; name: string; qty: number }[];
}

export interface Manifest {
  courier: string | null;
  orders: {
    id: string;
    orderId: string;
    awb: string | null;
    pincode: string | null;
    state: string | null;
    pieces: number;
  }[];
}

const address = (profile: Profile, kind: AddressKind) => profile?.addresses.find(a => a.kind === kind) ?? null;
export const pickupAddress = (profile: Profile) => address(profile, 'pickup') ?? address(profile, 'registered');

/** From the GSTIN, else from the registered address. */
export const sellerState = (profile: Profile): IndianState | null =>
  stateOfGstin(profile?.gstin) ?? stateOf(address(profile, 'registered')?.state);

export function printedSeller(profile: Profile, kind: DocumentKind): PrintedSeller {
  const invoice = kind === 'invoice';
  return {
    name: (invoice ? null : profile?.brandName) || profile?.legalName || null,
    gstin: invoice ? (profile?.gstin ?? null) : null,
    address: invoice ? address(profile, 'registered') : pickupAddress(profile),
    state: invoice ? (sellerState(profile)?.name ?? null) : null,
  };
}

/** Everything that is still missing, not only the first thing. */
export function invoiceProblems(profile: Profile, order: SellerOrder): string[] {
  if (order.platformId === SHOPIFY) return [IN_SHOPIFY];
  if (order.status === 'cancelled') return ['A cancelled order gets no invoice.'];
  const problems: string[] = [];
  const need = (ok: unknown, problem: string) => {
    if (!ok) problems.push(problem);
  };
  if (!order.invoiceSeller) {
    need(profile?.gstin && isGstin(profile.gstin), 'Add your GSTIN in the business details.');
    need(profile?.legalName, 'Add the legal name of your business in the business details.');
    const registered = address(profile, 'registered');
    need(registered, 'Add your registered address in the business details.');
    need(!registered || sellerState(profile), 'Correct the state of your registered address in the business details.');
  }
  if (!order.buyerState) problems.push("Add the buyer's state to the order.");
  else
    need(
      stateOf(order.buyerState),
      `"${order.buyerState}" is not an Indian state. Correct the buyer's state; an export needs another kind of invoice.`,
    );
  const items = order.items.filter(i => i.qty > 0);
  need(items.length, 'This order has no items.');
  for (const item of items) {
    // In an own sale the seller gave something away.
    need(
      item.pricePaise || order.platformId === DIRECT,
      `The price of ${item.sku} is not known. Add it in the catalog, then import this order again.`,
    );
    need(item.hsn, `Add the HSN code of ${item.sku} in the catalog.`);
    need(item.gstRate !== null, `Add the GST % of ${item.sku} in the catalog.`);
  }
  return [...new Set(problems)];
}

/** Only for an order that passed `invoiceProblems` and has its number. */
export function invoiceOf(profile: Profile, order: SellerOrder): Invoice {
  const seller = order.invoiceSeller ?? printedSeller(profile, 'invoice');
  const buyerState = stateOf(order.buyerState)!;
  const sameState = seller.state === buyerState.name;
  const lines = order.items
    .filter(i => i.qty > 0)
    .map(({ sku, name, hsn, gstRate, qty, pricePaise }: OrderItem): InvoiceLine => {
      const totalPaise = pricePaise * qty;
      return {
        sku,
        name,
        hsn: hsn!,
        gstRate: gstRate!,
        qty,
        pricePaise,
        ...splitTax(totalPaise, gstRate!, sameState),
        totalPaise,
      };
    });
  const sum = (field: keyof TaxSplit | 'totalPaise') => lines.reduce((total, l) => total + l[field], 0);
  return {
    id: order.id,
    orderId: order.orderId,
    platformId: order.platformId,
    invoiceNo: order.invoiceNo!,
    invoicedAt: order.invoicedAt!,
    seller,
    orderedAt: order.orderedAt,
    buyer: {
      name: order.buyerName,
      state: buyerState.name,
      stateCode: buyerState.code,
      pincode: order.buyerPincode,
    },
    sameState,
    lines,
    totals: {
      taxablePaise: sum('taxablePaise'),
      cgstPaise: sum('cgstPaise'),
      sgstPaise: sum('sgstPaise'),
      igstPaise: sum('igstPaise'),
      totalPaise: sum('totalPaise'),
    },
    amountInWords: amountInWords(sum('totalPaise')),
  };
}

export function labelProblems(profile: Profile, order: SellerOrder): string[] {
  if (order.platformId === SHOPIFY) return [IN_SHOPIFY];
  if (order.status === 'cancelled') return ['A cancelled order gets no label.'];
  const seller = printedSeller(profile, 'label');
  return [
    ...(seller.name ? [] : ['Add the name of your business in the business details.']),
    ...(seller.address ? [] : ['Add your pickup address in the business details.']),
  ];
}

export const labelOf = (order: SellerOrder): Label => ({
  id: order.id,
  orderId: order.orderId,
  platformId: order.platformId,
  buyer: { name: order.buyerName, state: order.buyerState, pincode: order.buyerPincode },
  awb: order.awb,
  courier: order.courier,
  items: order.items.filter(i => i.qty > 0).map(({ sku, name, qty }) => ({ sku, name, qty })),
});

export const manifestProblems = (order: SellerOrder): string[] =>
  order.platformId === SHOPIFY
    ? [IN_SHOPIFY]
    : order.status === 'packed' || order.status === 'shipped'
      ? []
      : ['Only packed and shipped orders go on the list for the courier.'];

export function manifestsOf(orders: SellerOrder[]): Manifest[] {
  const byCourier = new Map<string, Manifest>();
  for (const order of orders) {
    const key = order.courier?.trim().toLowerCase() ?? '';
    const manifest = byCourier.get(key) ?? { courier: order.courier, orders: [] };
    byCourier.set(key, manifest);
    manifest.orders.push({
      id: order.id,
      orderId: order.orderId,
      awb: order.awb,
      pincode: order.buyerPincode,
      state: order.buyerState,
      pieces: order.items.reduce((sum, i) => sum + i.qty, 0),
    });
  }
  return [...byCourier.values()].sort(
    (a, b) => Number(!a.courier) - Number(!b.courier) || (a.courier ?? '').localeCompare(b.courier ?? ''),
  );
}

const SMALL =
  'Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(
    ' ',
  );
const TENS = ' Ten Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety'.split(' ');

function words(n: number): string {
  for (const [size, name] of [
    [10_000_000, 'Crore'],
    [100_000, 'Lakh'],
    [1000, 'Thousand'],
    [100, 'Hundred'],
  ] as const) {
    if (n < size) continue;
    const rest = n % size;
    return `${words(Math.floor(n / size))} ${name}${rest ? ` ${words(rest)}` : ''}`;
  }
  if (n < 20) return SMALL[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? ` ${SMALL[n % 10]}` : '');
}

/** "One Lakh Twenty Thousand Rupees and Fifty Paise Only" */
export function amountInWords(paise: number): string {
  const [rupees, rest] = [Math.floor(paise / 100), paise % 100];
  return `${words(rupees)} ${rupees === 1 ? 'Rupee' : 'Rupees'}${rest ? ` and ${words(rest)} Paise` : ''} Only`;
}
