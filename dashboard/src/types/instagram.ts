/** Public Instagram data, as the Instagram service answers it (only what the tab shows). */
export type InstagramKind =
  | 'profile'
  | 'posts'
  | 'reels'
  | 'post'
  | 'comments'
  /** Everyone who commented under an account's posts: put together here, not a question the API knows. */
  | 'commenters'
  /** The list from Instagram's own export file; Instagram shows it to nobody without a login. */
  | 'followers'
  | 'search'
  | 'accounts'
  | 'similar'
  | 'location'
  | 'song'
  | 'highlights'
  | 'stories'
  | 'trending';

export interface InstagramUser {
  id: string | null;
  username: string | null;
  full_name?: string | null;
  link: string | null;
  profile_picture?: string | null;
  is_verified?: boolean | null;
}

export interface InstagramMedia {
  id: string;
  code?: string | null;
  link: string | null;
  type: string | null;
  product_type?: string | null;
  caption?: string | null;
  published_at?: string | null;
  image?: string | null;
  video?: { link?: string | null } | null;
  audio?: { id?: string | null; title?: string | null; artist?: string | null } | null;
  owner?: InstagramUser | null;
  stats?: { like_count: number | null; comment_count: number | null; play_count: number | null } | null;
}

export interface InstagramComment {
  id: string;
  text: string | null;
  created_at: string | null;
  like_count: number | null;
  user: InstagramUser | null;
  /** The post it is under, when comments of several posts are together. */
  post?: string;
}

export interface InstagramFollower {
  username: string;
  followed_at: string | null;
  link: string;
}

export interface InstagramHighlight {
  id: string;
  title: string | null;
  link: string | null;
  cover_image?: string | null;
}

export interface InstagramTrendSection {
  section: string;
  title: string | null;
  entries: Array<{ rank: number; keyword?: string | null; user?: InstagramUser | null }>;
}

/** One answer: which lists are in it depends on what was asked. A profile or a single post is the answer itself. */
export interface InstagramResult extends Partial<InstagramUser>, Partial<Omit<InstagramMedia, 'id' | 'link'>> {
  posts?: InstagramMedia[];
  reels?: InstagramMedia[];
  items?: InstagramMedia[];
  comments?: InstagramComment[];
  similar_users?: InstagramUser[];
  followers?: InstagramFollower[];
  highlights?: InstagramHighlight[];
  sections?: InstagramTrendSection[];
  biography?: string | null;
  bio_links?: Array<{ title: string | null; link: string }>;
  category?: string | null;
  follower_count?: number | null;
  following_count?: number | null;
  post_count?: number | null;
  is_private?: boolean | null;
  /** Whose posts these are. */
  user?: InstagramUser | null;
  /** Commenters only: there are posts left to read, and the ids of posts that could not be read. */
  unfinished?: boolean;
  skipped?: string[];
  /** A search as it was understood: without # and capitals. */
  query?: string;
  /** What had results, when the text typed had none: other words, or the id of the place or song named. */
  searched_for?: string;
  /** The places or songs a name could mean, best first; the first is the one shown. */
  matches?: Array<{ id: string; title: string }>;
  next_cursor?: string | null;
}
