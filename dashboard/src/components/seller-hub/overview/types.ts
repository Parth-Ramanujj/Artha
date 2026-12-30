import type { SellerRole } from '../hub';

export type AlertLevel = 'info' | 'warning' | 'error';

export interface SellerAlert {
  id: string;
  level: AlertLevel;
  text: string;
  /** The tab that fixes it, such as `orders?q=OD123`. */
  link: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface AlertPage {
  items: SellerAlert[];
  total: number;
  unread: number;
  page: number;
  pageSize: number;
}

export type StepKey = 'details' | 'product' | 'listing' | 'order';

/** A part that is null is not for this role. */
export interface Overview {
  role: SellerRole;
  readiness: { platformId: string; name: string; percent: number; missing: number }[] | null;
  listings:
    { platformId: string; name: string; draft: number; submitted: number; live: number; rejected: number }[] | null;
  actions: { text: string; level: AlertLevel; link: string }[];
  gettingStarted: { key: StepKey; done: boolean; link: string }[];
  /** The newest 10. */
  alerts: SellerAlert[];
  unread: number;
}

export type AlertChannel = 'telegram' | 'webhook' | 'email';

/** The token, the secret and the webhook's address never come back: only whether they are there. */
export interface AlertSettings {
  hasTelegramToken: boolean;
  telegramChatId: string | null;
  webhookHost: string | null;
  hasWebhookSecret: boolean;
  alertEmail: string | null;
  canEmail: boolean;
  canSaveSecrets: boolean;
}

/** null clears a field, one that is left out keeps its value. */
export interface SaveAlertSettings {
  telegramToken?: string | null;
  telegramChatId?: string | null;
  webhookUrl?: string | null;
  webhookSecret?: string | null;
  alertEmail?: string | null;
}
