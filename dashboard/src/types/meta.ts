/** Public Facebook Pages and Threads, as the API answers them (scraper-facebook.service.ts, scraper-threads.service.ts). */
export type FacebookKind = 'page' | 'posts' | 'comments' | 'search' | 'ads';
export type ThreadsKind = 'profile' | 'posts' | 'search';

export interface FacebookPage {
  id: string;
  name: string;
  username: string | null;
  link: string;
  about: string | null;
  category: string | null;
  website: string | null;
  picture: string | null;
  followers: number | null;
  likes: number | null;
}

export interface FacebookPost {
  id: string;
  link: string | null;
  text: string | null;
  created_at: string | null;
  by_page: boolean;
  reactions: number | null;
  comments: number | null;
  shares: number;
}

export interface FacebookComment {
  text: string | null;
  created_at: string | null;
  likes: number | null;
  replies: number | null;
}

export interface FacebookAd {
  id: string;
  account: string;
  account_id: string;
  account_link: string | null;
  account_picture: string | null;
  partner: string | null;
  started_at: string | null;
  platforms: string;
  copies: number;
  title: string | null;
  text: string | null;
  button: string | null;
  goes_to: string | null;
  picture: string | null;
  video: string | null;
  link: string | null;
}

export interface FacebookResult {
  ads?: FacebookAd[];
  /** The account the ads are of, when the typed name was found to be one. */
  account?: { id: string; name: string } | null;
  page?: FacebookPage;
  pages?: FacebookPage[];
  posts?: FacebookPost[];
  comments?: FacebookComment[];
  next_cursor?: string | null;
}

export interface ThreadsAccount {
  username: string;
  name: string | null;
  picture: string | null;
}

export interface ThreadsProfile extends ThreadsAccount {
  link: string;
  bio: string | null;
  verified: boolean;
  followers: number | null;
  week: { views: number | null; likes: number | null; replies: number | null; reposts: number | null };
}

export interface ThreadsPost {
  id: string;
  link: string | null;
  text: string | null;
  created_at: string | null;
  username: string;
  media: string | null;
  is_quote: boolean;
}

export interface ThreadsResult {
  profile?: ThreadsProfile;
  posts?: ThreadsPost[];
  next_cursor?: string | null;
  /** A word search that Meta has not approved yet: other people's posts come from a web search. */
  from_web?: boolean;
}
