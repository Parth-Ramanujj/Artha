import type { AlertChannel, AlertLevel, StepKey } from './types';

export const LEVEL_LABEL: Record<AlertLevel, string> = {
  error: 'Urgent',
  warning: 'Look at this',
  info: 'Good to know',
};

export const STEP_LABEL: Record<StepKey, string> = {
  details: 'Fill in your business name, GST number and pickup address',
  product: 'Add your first product',
  listing: 'Put a product on a marketplace',
  order: 'Bring in your first order',
};

export const CHANNEL_LABEL: Record<AlertChannel, string> = {
  telegram: 'Telegram',
  webhook: 'Webhook',
  email: 'Email',
};
