export type MetaAdsAccount =
  | { connected: false }
  | {
      connected: true;
      adAccountId: string;
      accountName: string;
      currency: string;
      pageId: string | null;
      pageName: string | null;
      instagramUserId: string | null;
      connectedAt: string;
      warning?: string | null;
    };

export interface MetaAdsPage {
  id: string;
  name: string;
  instagram: { id: string; username: string } | null;
}

export interface AdStats {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  ctr: number;
  conversations: number;
  leads: number;
  linkClicks: number;
}

export type AdDateRange = 'today' | 'yesterday' | 'last_7d' | 'last_30d' | 'maximum';

export interface AdCampaign {
  id: string;
  name: string;
  objective: string;
  status: string;
  effectiveStatus: string;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  createdAt: string;
  stats: AdStats;
}

export interface AdCampaignList {
  currency: string;
  preset: AdDateRange;
  totals: AdStats;
  campaigns: AdCampaign[];
}

export interface AdInCampaign {
  id: string;
  name: string;
  effectiveStatus: string;
  rejectionReasons: string[];
}

export interface AdLocation {
  key: string;
  name: string;
  region: string;
  country: string;
}

export interface CreateAdCampaignInput {
  name: string;
  goal: 'whatsapp' | 'website';
  websiteUrl?: string;
  callToAction?: 'LEARN_MORE' | 'SIGN_UP' | 'APPLY_NOW' | 'CONTACT_US' | 'GET_QUOTE';
  dailyBudget: number;
  startTime?: string;
  endTime?: string;
  countries?: string[];
  cities?: Array<{ key: string; name: string; radiusKm?: number }>;
  ageMin?: number;
  ageMax?: number;
  gender?: 'all' | 'male' | 'female';
  placements?: 'automatic' | 'facebook' | 'instagram' | 'facebook_instagram';
  specialAdCategory?: 'NONE' | 'FINANCIAL_PRODUCTS_SERVICES' | 'CREDIT' | 'EMPLOYMENT' | 'HOUSING';
  primaryText: string;
  headline: string;
  imageBase64?: string;
  imageUrl?: string;
}
