import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { createLogger } from '../../common/services/logger.service';
import { SocialAccount } from '../social-automation/entities/social-automation.entity';
import { xRead, type XCredentials, type XReply } from '../social-automation/services/x.api';
import type { XQueryDto } from './dto/scraper.dto';

export const X_KINDS = ['profile', 'posts', 'followers', 'following', 'search'] as const;
type XKind = (typeof X_KINDS)[number];

type Item = Record<string, unknown> & {
  public_metrics?: Record<string, number>;
  entities?: { url?: { urls?: Array<{ expanded_url?: string }> } };
  note_tweet?: { text?: string };
};

const USER_FIELDS = 'created_at,description,entities,location,profile_image_url,protected,public_metrics,verified';
const POST_FIELDS = 'author_id,created_at,note_tweet,public_metrics';
/** x.com addresses that are not an account. */
const PAGES = /^(explore|hashtag|home|i|intent|messages|notifications|search|settings)$/i;

/** The account or the post in "@name", "name" or a link; null for anything else. */
export function xTarget(text: string): { name?: string; post?: string } | null {
  const typed = text.trim();
  const link = /^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/([^?#]*)/i.exec(typed);
  if (!link) return /^@?\w{1,20}$/.test(typed) ? { name: typed.replace('@', '') } : null;
  const post = /(?:^|\/)status(?:es)?\/(\d{1,19})(?:\/|$)/.exec(link[1])?.[1];
  const first = link[1].split('/')[0].replace('@', '');
  const name = /^\w{1,20}$/.test(first) && !PAGES.test(first) ? first : undefined;
  return name || post ? { name, post } : null;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
/** X sends these three as HTML writes them. */
const plain = (v: unknown) => str(v)?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') ?? null;

function userView(u: Item) {
  const username = str(u.username) ?? '';
  return {
    id: str(u.id) ?? '',
    username,
    name: plain(u.name) ?? username,
    link: `https://x.com/${username}`,
    bio: plain(u.description),
    location: plain(u.location),
    website: str(u.entities?.url?.urls?.[0]?.expanded_url),
    picture: str(u.profile_image_url),
    verified: u.verified === true,
    is_private: u.protected === true,
    followers: u.public_metrics?.followers_count ?? null,
    following: u.public_metrics?.following_count ?? null,
    posts: u.public_metrics?.tweet_count ?? null,
    created_at: str(u.created_at),
  };
}

function postView(p: Item, authors: Map<unknown, Item>) {
  const id = str(p.id) ?? '';
  const author = authors.get(p.author_id);
  const n = p.public_metrics;
  return {
    id,
    link: `https://x.com/i/status/${id}`,
    text: plain(p.note_tweet?.text ?? p.text),
    created_at: str(p.created_at),
    views: n?.impression_count ?? null,
    likes: n?.like_count ?? null,
    replies: n?.reply_count ?? null,
    reposts: n?.retweet_count ?? null,
    author: author ? { username: str(author.username) ?? '', name: plain(author.name) ?? '' } : null,
  };
}

/**
 * Public X (Twitter) data from X's own API, with the keys of the business's connected X account. X charges that account
 * for every record it returns, so each call here is one page of a size the person chose, and nothing asks by itself.
 * Nothing is stored.
 */
@Injectable()
export class ScraperXService {
  private readonly logger = createLogger('ScraperXService');

  constructor(@InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>) {}

  async accounts(businessId: string) {
    const all = await this.accountRepo.find({ where: { businessId, platform: 'x' }, order: { createdAt: 'ASC' } });
    return all.map(({ id, accountName }) => ({ id, name: accountName }));
  }

  async get(businessId: string, kind: string, { account, q, count = 10, cursor }: XQueryDto) {
    if (!X_KINDS.includes(kind as XKind)) throw new BadRequestException(`kind must be one of: ${X_KINDS.join(', ')}`);
    const found = await this.accountRepo.findOne({
      where: { id: account, businessId, platform: 'x' },
      select: { id: true, accessToken: true },
    });
    if (!found)
      throw new NotFoundException('That X account is not connected any more. Connect it in Social Automation.');
    const creds = JSON.parse(found.accessToken) as XCredentials;
    const page: Record<string, string> = cursor ? { pagination_token: cursor } : {};

    if (kind === 'profile') {
      const name = xTarget(q)?.name;
      if (!name) throw new BadRequestException('Type the @name of an account, or paste its x.com link.');
      const { data } = await this.read<Item>(creds, `/2/users/by/username/${name}`, { 'user.fields': USER_FIELDS });
      if (!data) throw new NotFoundException('No X account has that name.');
      return { profile: userView(data) };
    }
    if (kind === 'search') {
      const post = xTarget(q)?.post;
      const words = q.trim();
      if (!words) throw new BadRequestException('Type some words, or paste the link of a post.');
      return this.posts(creds, '/2/tweets/search/recent', {
        query: post ? `conversation_id:${post} OR in_reply_to_tweet_id:${post}` : `(${words}) -is:retweet`,
        max_results: String(Math.min(count, 100)),
        expansions: 'author_id',
        ...page,
      });
    }

    if (!/^\d{1,19}$/.test(q)) throw new BadRequestException("q must be the account's id, from its profile");
    if (kind === 'posts')
      return this.posts(creds, `/2/users/${q}/tweets`, {
        max_results: String(Math.min(count, 100)),
        exclude: 'retweets',
        ...page,
      });
    const reply = await this.read<Item[]>(creds, `/2/users/${q}/${kind}`, {
      max_results: String(count),
      'user.fields': USER_FIELDS,
      ...page,
    });
    return { people: (reply.data ?? []).map(userView), next_cursor: reply.meta?.next_token ?? null };
  }

  private async posts(creds: XCredentials, path: string, query: Record<string, string>) {
    const reply = await this.read<Item[]>(creds, path, { 'tweet.fields': POST_FIELDS, ...query });
    const authors = new Map(reply.includes?.users?.map(u => [u.id, u]));
    return { posts: (reply.data ?? []).map(p => postView(p, authors)), next_cursor: reply.meta?.next_token ?? null };
  }

  private async read<T>(creds: XCredentials, path: string, query: Record<string, string>): Promise<XReply<T>> {
    let status: number;
    let body: XReply<T>;
    try {
      const answer = await xRead<T>(creds, path, query);
      status = answer.res.status;
      body = answer.body;
    } catch (err) {
      this.logger.warn(`X did not answer: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException(
        'X did not answer. Try again in a minute: X does not charge twice for the same records on the same day.',
      );
    }
    const said = body.errors?.[0]?.detail || body.errors?.[0]?.message || body.detail || body.title;
    if (status === 200) {
      // A name that does not exist, or a private or suspended account, is a 200 with only the reason.
      if (!body.data && said) throw new NotFoundException(`X says: ${said}`);
      return body;
    }
    this.logger.warn(`X answered ${status} to a read`);
    if (status === 401)
      throw new BadRequestException('X does not accept the keys of this account. Put new keys in Social Automation.');
    if (status === 402)
      throw new BadRequestException('This X account has no credit left. Add credit at console.x.com, then try again.');
    if (status === 429)
      throw new ServiceUnavailableException(
        `X is asking to wait. Try again in 15 minutes.${said ? ` X says: ${said}` : ''}`,
      );
    if (status >= 500) throw new ServiceUnavailableException('X has a problem right now. Try again later.');
    throw new BadRequestException(`X refused this${said ? `: ${said}` : ` (${status}).`}`);
  }
}
