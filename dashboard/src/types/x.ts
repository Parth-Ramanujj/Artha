/** Public X (Twitter) data, as the API answers it (scraper-x.service.ts). */
export type XKind = 'profile' | 'posts' | 'followers' | 'following' | 'search';

export interface XAccount {
  id: string;
  name: string;
}

export interface XUser {
  id: string;
  username: string;
  name: string;
  link: string;
  bio: string | null;
  location: string | null;
  website: string | null;
  picture: string | null;
  verified: boolean;
  is_private: boolean;
  followers: number | null;
  following: number | null;
  posts: number | null;
  created_at: string | null;
}

export interface XPost {
  id: string;
  link: string;
  text: string | null;
  created_at: string | null;
  views: number | null;
  likes: number | null;
  replies: number | null;
  reposts: number | null;
  /** Only in a search: elsewhere the posts are the account's own. */
  author: { username: string; name: string } | null;
}

export interface XResult {
  profile?: XUser;
  people?: XUser[];
  posts?: XPost[];
  next_cursor?: string | null;
}
