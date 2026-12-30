import type { PaymentField } from './types';

// English texts, shown through mt(). areaLabels.test.ts checks their translations.

export const FIELD_LABEL: Record<PaymentField, string> = {
  orderId: 'Order number',
  amount: 'Amount paid',
  ref: 'Payment id (UTR)',
  on: 'Payment date',
  type: 'Type of payment',
};

export const UNPAID_LABEL = { unpaid: 'Not paid yet', unchecked: 'Not checked' };
