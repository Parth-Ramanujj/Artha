export type YoutubePrivacy = 'public' | 'unlisted' | 'private';

export interface YoutubeSettings {
  footer: string;
  whatsappNumber: string;
  defaults: { privacy: YoutubePrivacy; categoryId: string; tags: string[]; madeForKids: boolean };
  moderation: {
    enabled: boolean;
    action: 'heldForReview' | 'rejected';
    banAuthor: boolean;
    blockLinks: boolean;
    blockPhones: boolean;
    blockScams: boolean;
    blockedWords: string[];
  };
  alerts: {
    sessionId: string;
    ownerPhone: string;
    announceNewVideos: boolean;
    announceChats: string[];
    announceTemplate: string;
    weeklyReport: boolean;
    competitorAlerts: boolean;
  };
  competitors: Array<{ channelId: string; title: string }>;
}

export interface YoutubeQuota {
  day: string;
  used: number;
  limit: number;
  left: number;
}

export interface YoutubeStats {
  channel: { title: string; thumbnail: string; subscribers: number; views: number; videos: number };
  recent: Array<{ id: string; title: string; publishedAt: string; views: number; likes: number; comments: number }>;
  lastReport: { subscribers: number; views: number; videos: number; at: string } | null;
  quota: YoutubeQuota;
}

export interface SplitJob {
  id: string;
  status: 'downloading' | 'splitting' | 'saving' | 'done' | 'failed';
  title: string;
  duration?: number;
  parts?: number;
  postIds: string[];
  error?: string;
  startedAt: string;
}

export interface BulkReplaceResult {
  scanned: number;
  matches?: Array<{ id: string; title: string }>;
  quotaNeeded?: number;
  updated?: number;
  failed?: Array<{ id: string; title: string; error: string }>;
}
