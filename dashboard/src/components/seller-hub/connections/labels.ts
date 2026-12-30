import type { ConnectionStatus, JobStatus, JobType } from './types';

export const VIEW_LABEL = { accounts: 'Accounts', jobs: 'Updates', calls: 'Technical log' };
export type View = keyof typeof VIEW_LABEL;

export const CONNECTION_STATUS_LABEL: Record<ConnectionStatus | 'login', string> = {
  new: 'Not tried yet',
  ok: 'Works',
  error: 'Does not work',
  off: 'Switched off',
  login: 'Log in at the marketplace to finish',
};

export const JOB_STATUS_LABEL: Record<JobStatus, string> = {
  queued: 'Waiting',
  running: 'Running',
  done: 'Done',
  dead: 'Stopped',
  cancelled: 'Cancelled',
};

export const JOB_TYPE_LABEL: Record<JobType, string> = {
  push_stock: 'Sending stock',
  push_price: 'Sending prices',
  pull_orders: 'Reading orders',
};

/** A moment in Indian time: "30 Dec 2026, 4:05 pm". */
export const timeText = (at: string) =>
  new Date(at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
