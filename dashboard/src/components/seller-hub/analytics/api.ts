import { request } from '../../../services/api';
import type { Analytics } from './types';

export const analytics = (days: number) => request<Analytics>(`/seller-hub/insights/analytics?days=${days}`);
