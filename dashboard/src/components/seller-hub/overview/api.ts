import { request } from '../../../services/api';
import { query } from '../hub';
import type { AlertChannel, AlertPage, AlertSettings, Overview, SaveAlertSettings } from './types';

const PATH = '/seller-hub/insights';

export const overviewApi = {
  overview: () => request<Overview>(`${PATH}/overview`),
  alerts: (filter: { page?: number; unread?: boolean }) => request<AlertPage>(`${PATH}/alerts${query(filter)}`),
  /** Without ids: all of them. */
  markRead: (ids?: string[]) =>
    request<{ unread: number }>(`${PATH}/alerts/read`, { method: 'POST', body: JSON.stringify({ ids }) }),
  settings: () => request<AlertSettings>(`${PATH}/alert-settings`),
  saveSettings: (body: SaveAlertSettings) =>
    request<AlertSettings>(`${PATH}/alert-settings`, { method: 'PUT', body: JSON.stringify(body) }),
  testSettings: () =>
    request<{ results: { channel: AlertChannel; error: string | null }[] }>(`${PATH}/alert-settings/test`, {
      method: 'POST',
    }),
};

export const OVERVIEW = ['seller-hub', 'overview'];
export const ALERTS = ['seller-hub', 'alerts'];
export const ALERT_SETTINGS = ['seller-hub', 'alert-settings'];
