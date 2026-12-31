import { request } from './api';
import type { UserRole } from '../types/role';

/** A login ID + password made by the super admin (see src/modules/auth/accounts). */
export interface UserAccount {
  id: string;
  loginId: string;
  name: string;
  businessId: string | null;
  role: UserRole;
  allowedFeatures: string[] | null;
  isActive: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface NewAccount {
  loginId: string;
  name: string;
  password: string;
  businessId?: string;
  role?: UserRole;
  allowedFeatures?: string[];
}

const json = (body: unknown) => ({ body: JSON.stringify(body) });

export const accountsApi = {
  list: (businessId?: string) =>
    request<UserAccount[]>(`/accounts${businessId ? `?businessId=${encodeURIComponent(businessId)}` : ''}`),
  create: (data: NewAccount) => request<UserAccount>('/accounts', { method: 'POST', ...json(data) }),
  update: (id: string, data: Partial<Pick<UserAccount, 'name' | 'role' | 'allowedFeatures' | 'isActive'>>) =>
    request<UserAccount>(`/accounts/${id}`, { method: 'PATCH', ...json(data) }),
  setPassword: (id: string, password: string) =>
    request<void>(`/accounts/${id}/password`, { method: 'POST', ...json({ password }) }),
  remove: (id: string) => request<void>(`/accounts/${id}`, { method: 'DELETE' }),
  /** Own password; the server logs out the other devices and keeps this one. */
  changeOwnPassword: (currentPassword: string, newPassword: string) =>
    request<void>('/accounts/me/password', { method: 'POST', ...json({ currentPassword, newPassword }) }),
};
