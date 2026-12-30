import { request } from '../../../services/api';
import type { SellerRole } from '../hub';

export interface TeamMember {
  id: string;
  kind: 'login' | 'key';
  name: string;
  role: SellerRole;
  /** false: switched off, expired, or its permissions leave the Seller Hub out. */
  canOpen: boolean;
  lastUsedAt: string | null;
  isMe: boolean;
}

export const teamApi = {
  list: () => request<{ items: TeamMember[] }>('/seller-hub/team'),
  setRole: (id: string, role: SellerRole) =>
    request<TeamMember>(`/seller-hub/team/${id}`, { method: 'PUT', body: JSON.stringify({ role }) }),
};
