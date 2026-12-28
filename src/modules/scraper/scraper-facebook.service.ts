import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { META_VERSION } from '../social-automation/services/meta-version';
import { facebookAds } from './facebook-ads';
import { metaRead, num, str, type MetaList } from './meta-read';

export const FACEBOOK_KINDS = ['page', 'posts', 'comments', 'search', 'ads'] as const;
type FacebookKind = (typeof FACEBOOK_KINDS)[number];

type Item = Record<string, unknown>;

const PAGE_FIELDS = 'id,name,username,about,category,fan_count,followers_count,link,website,picture.width(200){url}';
const POST_FIELDS =
  'id,created_time,message,permalink_url,shares,from{id},reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count)';
/** facebook.com addresses that are not a Page. */
const NOT_PAGES =
  /^(ads|business|events|gaming|groups|hashtag|help|login|marketplace|me|people|photo|reel|search|share|stories|watch)$/i;

/** The Page in "@name", "name" or a link: its name or its number; null for anything else. */
export function facebookPage(text: string): string | null {
  const typed = text.trim();
  const link = /^(?:https?:\/\/)?(?:[\w-]+\.)?(?:facebook|fb)\.com\/([^?#]*)(?:\?([^#]*))?/i.exec(typed);
  let name = typed.replace(/^@/, '');
  if (link) {
    const parts = link[1].split('/').filter(Boolean);
    name = (/^(pages|p)$/i.test(parts[0]) ? parts.at(-1) : parts[0]) ?? '';
    if (name === 'profile.php') name = new URLSearchParams(link[2]).get('id') ?? '';
    // A Page without a name of its own is "Its-Title-1234567890".
    name = /-(\d{6,})$/.exec(name)?.[1] ?? name;
  }
  return /^[a-z0-9][a-z0-9.]{0,79}$/i.test(name) && !NOT_PAGES.test(name) ? name : null;
}

const total = (edge: unknown) =>
  num((edge as { summary?: { total_count?: unknown } } | undefined)?.summary?.total_count);

const pageView = (p: Item) => ({
  id: str(p.id) ?? '',
  name: str(p.name) ?? '',
  username: str(p.username),
  link: str(p.link) ?? `https://www.facebook.com/${str(p.id) ?? ''}`,
  about: str(p.about),
  category: str(p.category),
  website: str(p.website),
  picture: str((p.picture as { data?: { url?: unknown } } | undefined)?.data?.url),
  followers: num(p.followers_count),
  likes: num(p.fan_count),
});

const postView = (p: Item, page: string) => ({
  id: str(p.id) ?? '',
  link: str(p.permalink_url),
  text: str(p.message),
  created_at: str(p.created_time),
  /** false: a visitor wrote it on the Page. Facebook hides who. */
  by_page: (p.from as { id?: unknown } | undefined)?.id === page,
  reactions: total(p.reactions),
  comments: total(p.comments),
  shares: num((p.shares as { count?: unknown } | undefined)?.count) ?? 0,
});

const commentView = (c: Item) => ({
  text: str(c.message),
  created_at: str(c.created_time),
  likes: num(c.like_count),
  replies: num(c.comment_count),
});

/**
 * Public Facebook Pages from Meta's own API, asked as the app itself. It needs Meta's approval ("Page Public Content
 * Access"): before that Meta answers only for Pages whose admin also has a role on the app. Steps: https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/app-review.
 * Nothing is stored, and Meta does not say who commented. Ads are the exception: they come from SerpApi (facebook-ads.ts).
 */
@Injectable()
export class ScraperFacebookService {
  async get(kind: string, q: string, cursor?: string) {
    if (!FACEBOOK_KINDS.includes(kind as FacebookKind))
      throw new BadRequestException(`kind must be one of: ${FACEBOOK_KINDS.join(', ')}`);
    const after: Record<string, string> = cursor ? { after: cursor } : {};

    if (kind === 'ads') {
      const who = /(?:facebook|fb)\.com\//i.test(q) ? facebookPage(q) : q.trim().replace(/^@/, '');
      if (!who) throw new BadRequestException('Type the name of the account, or paste its facebook.com link.');
      return facebookAds(who, cursor);
    }
    if (kind === 'page') {
      const page = facebookPage(q);
      if (!page)
        throw new BadRequestException('Type the name of a Page from its address, or paste its facebook.com link.');
      return { page: pageView(await this.ask<Item>(page, { fields: PAGE_FIELDS })) };
    }
    if (kind === 'search') {
      const found = await this.ask<MetaList<Item>>('pages/search', { q: q.trim(), fields: 'id,name,link' });
      return { pages: (found.data ?? []).map(pageView), next_cursor: null };
    }
    if (kind === 'posts') {
      if (!/^\d{1,25}$/.test(q)) throw new BadRequestException("q must be the Page's id, from its details");
      const feed = await this.ask<MetaList<Item>>(`${q}/feed`, { fields: POST_FIELDS, limit: '50', ...after });
      return { posts: (feed.data ?? []).map(p => postView(p, q)), next_cursor: next(feed) };
    }
    if (!/^\d{1,25}_\d{1,25}$/.test(q)) throw new BadRequestException("q must be a post's id, from the list of posts");
    const read = await this.ask<MetaList<Item>>(`${q}/comments`, {
      fields: 'message,created_time,like_count,comment_count',
      order: 'reverse_chronological',
      limit: '100',
      ...after,
    });
    return { comments: (read.data ?? []).map(commentView), next_cursor: next(read) };
  }

  private ask<T>(path: string, params: Record<string, string>): Promise<T> {
    const id = process.env.META_RESEARCH_APP_ID?.trim();
    const secret = process.env.META_RESEARCH_APP_SECRET?.trim();
    if (!id || !secret)
      throw new ServiceUnavailableException(
        'Facebook is not set up yet. It needs a Meta app, saved on the server as META_RESEARCH_APP_ID and META_RESEARCH_APP_SECRET.',
      );
    const query = new URLSearchParams({ ...params, access_token: `${id}|${secret}` });
    return metaRead<T>('Facebook', `https://graph.facebook.com/${META_VERSION}/${path}?${query}`);
  }
}

const next = (list: MetaList<unknown>) => (list.paging?.next && list.paging.cursors?.after) || null;
