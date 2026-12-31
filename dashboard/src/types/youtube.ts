/** Public YouTube data, as the API answers it (scraper-youtube.service.ts). A count is null when YouTube hides it. */
export type YoutubeKind =
  | 'channel'
  | 'videos'
  | 'comments'
  /** The people in the comments: put together here from `comments`. */
  | 'commenters'
  | 'channels';

export interface YoutubeChannel {
  id: string;
  title: string | null;
  handle: string | null;
  link: string;
  description: string | null;
  picture: string | null;
  country: string | null;
  created_at: string | null;
  subscribers: number | null;
  videos: number | null;
  views: number | null;
}

export interface YoutubeVideo {
  id: string;
  title: string | null;
  link: string;
  description: string | null;
  image: string | null;
  published_at: string | null;
  /** ISO 8601, like PT1H2M3S. */
  duration: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
}

export interface YoutubeComment {
  id: string;
  text: string | null;
  /** It has a picture or GIF, perhaps nothing else. */
  picture: boolean;
  created_at: string | null;
  likes: number | null;
  video: string | null;
  link: string;
  reply: boolean;
  author: { id: string; name: string | null; link: string } | null;
}

/** One answer: which of these are in it depends on what was asked. */
export interface YoutubeResult {
  channel?: YoutubeChannel;
  videos?: YoutubeVideo[];
  comments?: YoutubeComment[];
  /** The channel whose comments these are. */
  owner?: string | null;
  channels?: YoutubeChannel[];
  next_cursor?: string | null;
}

/** A connected YouTube account that can subscribe. */
export interface YoutubeAccount {
  id: string;
  name: string;
}
