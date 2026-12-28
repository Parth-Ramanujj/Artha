/** A public Telegram page, as the API answers it (scraper-telegram.service.ts). */
export interface TelegramChat {
  name: string;
  link: string;
  title: string;
  description: string | null;
  picture: string | null;
  /** As Telegram writes them, like "29.8K subscribers" or "9 742 members, 1 460 online". */
  counts: string[];
  /** False for a person or a bot. */
  can_join: boolean;
}

export interface TelegramPost {
  id: string;
  link: string;
  text: string | null;
  published_at: string | null;
  views: string | null;
  image: string | null;
  video: string | null;
}

export interface TelegramResult {
  chat: TelegramChat;
  /** Newest first; null when Telegram shows none on the web, as for a group. */
  posts: TelegramPost[] | null;
  next_before: string | null;
}
