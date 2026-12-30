import type { DocumentKind, NewReturn, OrderField, OrderStatus, ReturnReason, Sla } from './types';

// English texts, shown through mt(). areaLabels.test.ts checks them against gu and hi.

export const STATUS_LABEL: Record<OrderStatus, string> = {
  new: 'New',
  accepted: 'Accepted',
  packed: 'Packed',
  shipped: 'Shipped',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
  rto: 'RTO',
};

/** What the button does that moves an order there. No order moves back to new. */
export const MOVE_LABEL = {
  accepted: 'Accept',
  packed: 'Mark packed',
  shipped: 'Mark shipped',
  delivered: 'Mark delivered',
};
export type Move = keyof typeof MOVE_LABEL;

export const SLA_LABEL: Record<Sla, string> = {
  ok: 'On time',
  at_risk: 'Less than 12 h left',
  breached: 'Late',
};

export const TIME_LABEL = {
  minutes: '{{n}} min left',
  hours: '{{n}} h left',
  days: '{{n}} days left',
  lateMinutes: 'Late by {{n}} min',
  lateHours: 'Late by {{n}} h',
  lateDays: 'Late by {{n}} days',
};

export const KIND_LABEL: Record<NewReturn['kind'], string> = {
  return: 'Return: the buyer sent it back',
  rto: 'RTO: it never reached the buyer',
};

export const REASON_LABEL: Record<ReturnReason, string> = {
  size_fit: 'Size or fit',
  damaged: 'Damaged or defective',
  not_as_described: 'Not as described',
  wrong_item: 'Wrong item sent',
  changed_mind: 'Changed mind',
  quality: 'Quality',
  buyer_not_available: 'Buyer not available (RTO)',
  address_issue: 'Address issue (RTO)',
  refused_at_door: 'Refused at door (RTO)',
  other: 'Other',
};

/** What to do when many orders come back for this reason. */
export const ADVICE_LABEL: Record<ReturnReason, string> = {
  size_fit: 'Check the size chart in the listing against the real pieces.',
  damaged: 'Look at the packing and at the courier, and check the pieces before you pack them.',
  not_as_described: 'Compare the photos, the colour and the text of the listing with the real product.',
  wrong_item: 'Check the SKU on the label against the piece before you close the parcel.',
  changed_mind: 'Send faster and show clear photos, so that buyers know what they get.',
  quality: 'Talk to your supplier and check the next lot before you sell it.',
  buyer_not_available: 'Call or message the buyer before the delivery.',
  address_issue: 'Check the address and the PIN code before you pack.',
  refused_at_door: 'Confirm cash on delivery orders by phone before you send them.',
  other: 'Write a short note with each return, so that you can see what they have in common.',
};

export const CONDITION_LABEL: Record<NewReturn['condition'], string> = {
  good: 'Good: the pieces go back to the stock',
  damaged: 'Damaged: the pieces do not go back to the stock',
};

export const SETTLEMENT_LABEL = {
  matched: 'Paid as expected',
  short: 'Paid too little',
  over: 'Paid too much',
};

export const FIELD_LABEL: Record<OrderField, string> = {
  orderId: 'Order number',
  sku: 'SKU',
  name: 'Product name',
  qty: 'Pieces',
  price: 'Price of one piece',
  lineTotal: 'Price of all pieces',
  status: 'Status',
  orderedAt: 'Order date',
  dispatchBy: 'Dispatch by',
  buyerName: 'Buyer name',
  buyerState: 'Buyer state',
  buyerPincode: 'Buyer PIN code',
  awb: 'AWB',
  courier: 'Courier',
};

export const PRINT_LABEL: Record<DocumentKind, string> = {
  invoice: 'Print invoices',
  label: 'Print labels',
  manifest: 'Print courier list',
};

/** The names the API knows. They stay in English, as on the invoice. */
export const STATES = [
  'Andaman and Nicobar Islands',
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chandigarh',
  'Chhattisgarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jammu and Kashmir',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Ladakh',
  'Lakshadweep',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Puducherry',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
];

/** A moment in Indian time: "30 Dec 2026, 4:05 pm". */
export const timeText = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
