import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createLogger } from '../../common/services/logger.service';
import { IntegrationType } from '../integrations/entities/integration.entity';
import { GoogleWorkspaceService } from '../integrations/google/google-workspace.service';
import { IntegrationService } from '../integrations/integration.service';

export const YOUTUBE_KINDS = ['channel', 'videos', 'comments', 'channels'] as const;
export type YoutubeKind = (typeof YOUTUBE_KINDS)[number];

const API = 'https://www.googleapis.com/youtube/v3/';
const TIMEOUT_MS = 20_000;
const CHANNEL_ID = /^UC[\w-]{22}$/;
const VIDEO_ID = /^[\w-]{11}$/;

/** What the text names: a video, or a channel by the filter that finds it. */
type Target = { video: string } | { channel: { id: string } | { forHandle: string } | { forUsername: string } };

/** A channel's handle, id or link, or a video's link. */
export function youtubeTarget(text: string): Target {
  const typed = text.trim();
  if (CHANNEL_ID.test(typed)) return { channel: { id: typed } };
  const link = /^(?:https?:\/\/)?(?:[\w-]+\.)*(youtube\.com|youtu\.be)(\/[^?#]*)?(\?[^#]*)?/i.exec(typed);
  let handle = typed;
  if (link) {
    const [first = '', second = ''] = (link[2] ?? '').split('/').filter(Boolean);
    const video = /be$/i.test(link[1])
      ? first
      : first === 'watch'
        ? (new URLSearchParams(link[3]).get('v') ?? '')
        : /^(shorts|live|embed)$/.test(first)
          ? second
          : '';
    if (VIDEO_ID.test(video)) return { video };
    if (first === 'channel' && CHANNEL_ID.test(second)) return { channel: { id: second } };
    if (first === 'user' && second) return { channel: { forUsername: second } };
    handle = first === 'c' ? second : first;
    try {
      // A handle in another script is escaped in a copied link.
      handle = decodeURIComponent(handle);
    } catch {
      handle = '';
    }
  }
  handle = handle.replace(/^@/, '');
  if (!handle || /[\s/?#]/.test(handle))
    throw new BadRequestException('Type a channel’s @handle, or paste the link of a channel or a video.');
  return { channel: { forHandle: handle } };
}

interface Item {
  id?: string;
  snippet?: Record<string, unknown>;
  statistics?: Record<string, unknown>;
  contentDetails?: Record<string, unknown>;
  replies?: { comments?: Item[] };
}
interface List {
  items?: Item[];
  nextPageToken?: string;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
/** Google's reasons can have links and code marks in them. */
const plain = (message: string) => message.replace(/<[^>]*>/g, '');
/** Counts come as text; a hidden one does not come at all. */
const num = (v: unknown) => (v === undefined || v === null ? null : Number(v));
const picture = (s?: Record<string, unknown>) => {
  const sizes = s?.thumbnails as Record<string, { url?: string }> | undefined;
  return sizes?.medium?.url ?? sizes?.default?.url ?? null;
};

function channelView({ id, snippet: s, statistics: n }: Item) {
  return {
    id,
    title: str(s?.title),
    handle: str(s?.customUrl),
    link: `https://www.youtube.com/channel/${id}`,
    description: str(s?.description),
    picture: picture(s),
    country: str(s?.country),
    // Google gives 1970 for a few channels, YouTube's own among them: it means not known.
    created_at: str(s?.publishedAt)?.startsWith('1970') ? null : str(s?.publishedAt),
    subscribers: n?.hiddenSubscriberCount ? null : num(n?.subscriberCount),
    videos: num(n?.videoCount),
    views: num(n?.viewCount),
  };
}

function videoView({ id, snippet: s, statistics: n, contentDetails: d }: Item) {
  return {
    id,
    title: str(s?.title),
    link: `https://www.youtube.com/watch?v=${id}`,
    description: str(s?.description),
    image: picture(s),
    published_at: str(s?.publishedAt),
    duration: str(d?.duration),
    views: num(n?.viewCount),
    likes: num(n?.likeCount),
    comments: num(n?.commentCount),
  };
}

function commentView({ id, snippet: s }: Item, video: string | null, reply: boolean) {
  const author = str((s?.authorChannelId as { value?: string } | undefined)?.value);
  return {
    id,
    text: str(s?.textDisplay),
    /** A comment can be only a picture or GIF. Its address stops working after six hours, so it is not passed on. */
    picture: !!s?.imageUrl,
    created_at: str(s?.publishedAt),
    likes: num(s?.likeCount),
    video,
    link: `https://www.youtube.com/watch?v=${video}&lc=${id}`,
    reply,
    author: author && {
      id: author,
      name: str(s?.authorDisplayName),
      link: `https://www.youtube.com/channel/${author}`,
    },
  };
}

/**
 * Public YouTube data from Google's own API: free, with YOUTUBE_API_KEY. YouTube forbids reading its pages by program,
 * so there is no other way in here. Nothing is stored.
 */
@Injectable()
export class ScraperYoutubeService {
  private readonly logger = createLogger('ScraperYoutubeService');

  constructor(
    private readonly google: GoogleWorkspaceService,
    private readonly integrations: IntegrationService,
  ) {}

  async get(kind: string, text?: string, cursor?: string) {
    if (!(YOUTUBE_KINDS as readonly string[]).includes(kind))
      throw new BadRequestException(`kind must be one of ${YOUTUBE_KINDS.join(', ')}`);
    const typed = text?.trim();
    if (!typed) throw new BadRequestException('Type what to look for');
    const page: Record<string, string> = cursor ? { pageToken: cursor } : {};
    if (kind === 'channels') return this.findChannels(typed, page);

    const target = youtubeTarget(typed);
    if (kind === 'comments') return this.comments(target, page);
    const channel = await this.channel(target);
    return kind === 'channel' ? { channel: channelView(channel) } : this.videos(channel, page);
  }

  /** The business's YouTube connections that can subscribe. */
  async accounts(businessId: string) {
    const all = await this.integrations.findAll(businessId, IntegrationType.GOOGLE_YOUTUBE);
    return all.map(({ id, name }) => ({ id, name }));
  }

  // shortcut: these 50 units are not in Social Automation's own count of today's use; share the counter if people
  // subscribe so often that replies run out of quota.
  async subscribe(businessId: string, accountId: string, channelId: string): Promise<{ already: boolean }> {
    const account = await this.integrations.findOne(accountId, businessId);
    if (account.type !== (IntegrationType.GOOGLE_YOUTUBE as string))
      throw new BadRequestException('That connection is not a YouTube connection');
    try {
      await this.google.youtubeApi(
        account,
        'POST',
        'subscriptions',
        { part: 'snippet' },
        { snippet: { resourceId: { kind: 'youtube#channel', channelId } } },
      );
      return { already: false };
    } catch (err) {
      if (!(err instanceof BadRequestException)) throw err;
      if (/already exists/i.test(err.message)) return { already: true };
      throw new BadRequestException(plain(err.message));
    }
  }

  private async channel(target: Target, parts = 'snippet,statistics,contentDetails'): Promise<Item> {
    let filter = 'channel' in target ? target.channel : undefined;
    if ('video' in target) {
      const video = (await this.ask('videos', { part: 'snippet', id: target.video })).items?.[0];
      const id = str(video?.snippet?.channelId);
      if (!id) throw new NotFoundException('That video was not found. It may be private or deleted.');
      filter = { id };
    }
    const found = (await this.ask('channels', { part: parts, ...filter })).items?.[0];
    if (!found?.id)
      throw new NotFoundException('No channel has that handle. A handle is the name with @ on the channel’s page.');
    return found;
  }

  private async videos(channel: Item, page: Record<string, string>) {
    const lists = channel.contentDetails?.relatedPlaylists as { uploads?: string } | undefined;
    const uploads: List = lists?.uploads
      ? await this.ask('playlistItems', {
          part: 'contentDetails',
          playlistId: lists.uploads,
          maxResults: '50',
          ...page,
        }).catch((err: unknown) => {
          // A channel that never uploaded has no such list.
          if (err instanceof NotFoundException) return {};
          throw err;
        })
      : {};
    const ids = (uploads.items ?? []).map(i => str(i.contentDetails?.videoId)).filter(Boolean);
    const read = ids.length
      ? await this.ask('videos', { part: 'snippet,statistics,contentDetails', id: ids.join(',') })
      : {};
    return {
      channel: channelView(channel),
      videos: (read.items ?? []).map(videoView),
      next_cursor: uploads.nextPageToken ?? null,
    };
  }

  /** The comments of one video, or of all a channel's videos, newest first, with the replies YouTube sends along. */
  private async comments(target: Target, page: Record<string, string>) {
    const about: Record<string, string> =
      'video' in target
        ? { videoId: target.video }
        : {
            allThreadsRelatedToChannelId:
              'id' in target.channel ? target.channel.id : String((await this.channel(target, 'id')).id),
          };
    const read = await this.ask('commentThreads', {
      part: 'snippet,replies',
      textFormat: 'plainText',
      order: 'time',
      maxResults: '100',
      ...about,
      ...page,
    });
    const threads = read.items ?? [];
    return {
      /** Whose videos these are, so that their own answers are not counted as a visitor's. */
      owner: about.allThreadsRelatedToChannelId ?? str(threads[0]?.snippet?.channelId),
      comments: threads.flatMap(t => {
        const top = t.snippet?.topLevelComment as Item | undefined;
        const video = str(t.snippet?.videoId);
        const replies = (t.replies?.comments ?? []).map(r => commentView(r, video, true));
        return top ? [commentView(top, video, false), ...replies] : replies;
      }),
      next_cursor: read.nextPageToken ?? null,
    };
  }

  private async findChannels(words: string, page: Record<string, string>) {
    const found = await this.ask('search', { part: 'snippet', type: 'channel', q: words, maxResults: '25', ...page });
    const ids = (found.items ?? []).map(i => str(i.snippet?.channelId)).filter((id): id is string => !!id);
    const read = ids.length ? await this.ask('channels', { part: 'snippet,statistics', id: ids.join(',') }) : {};
    // The second answer has the counts, but not the order of the search.
    const known = new Map((read.items ?? []).map(c => [c.id, c]));
    return {
      channels: ids.flatMap(id => known.get(id) ?? []).map(channelView),
      next_cursor: found.nextPageToken ?? null,
    };
  }

  private async ask(path: string, params: Record<string, string>): Promise<List> {
    const key = process.env.YOUTUBE_API_KEY?.trim();
    if (!key)
      throw new ServiceUnavailableException(
        'YouTube is not set up yet. It needs a free Google API key, saved on the server as YOUTUBE_API_KEY.',
      );
    let status: number;
    let body: List & { error?: GoogleError };
    try {
      const res = await fetch(`${API}${path}?${new URLSearchParams(params)}`, {
        // In a header, so that the key is in no address and no log.
        headers: { 'X-Goog-Api-Key': key },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = res.status;
      body = (await res.json()) as typeof body;
    } catch (err) {
      this.logger.warn(`YouTube did not answer: ${err instanceof Error ? err.message : String(err)}`);
      throw new ServiceUnavailableException('YouTube did not answer. Try again in a minute.');
    }
    if (status === 200) return body;
    if (body.error?.errors?.[0]?.reason === 'commentsDisabled') return {};
    this.logger.warn(`YouTube ${path} failed (${status}): ${body.error?.message ?? 'no reason given'}`);
    throw refusal(status, body.error);
  }
}

interface GoogleError {
  message?: string;
  errors?: Array<{ reason?: string }>;
  details?: Array<{ reason?: string; metadata?: { quota_unit?: string } }>;
}

/** Google's error as what to do about it. */
function refusal(status: number, error?: GoogleError): HttpException {
  const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map(e => e.reason ?? '');
  const is = (...names: string[]) => names.some(n => reasons.includes(n));
  if (is('API_KEY_INVALID'))
    return new ServiceUnavailableException('The YouTube API key is not valid. Check YOUTUBE_API_KEY on the server.');
  // The channel search has a daily limit of its own, which Google can report as a rate limit counted per day.
  const perDay = error?.details?.some(d => d.metadata?.quota_unit?.startsWith('1/d/'));
  if (perDay || is('quotaExceeded', 'dailyLimitExceeded'))
    return new HttpException(
      'Today’s free YouTube limit is used up. It starts again at about 1 pm Indian time.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  if (status === 429 || is('rateLimitExceeded', 'userRateLimitExceeded'))
    return new HttpException('Too many questions to YouTube at once. Wait a minute.', HttpStatus.TOO_MANY_REQUESTS);
  if (is('invalidPageToken')) return new BadRequestException('This list has expired. Press Get to load it again.');
  if (status === 404) return new NotFoundException('YouTube has nothing there. It may be private or deleted.');
  if (reasons.some(r => /^(API_KEY_|SERVICE_DISABLED$|ACCESS_DENIED$|accessNotConfigured$|ipRefererBlocked$)/.test(r)))
    return new ServiceUnavailableException(
      'Google does not let this API key read YouTube. In Google Cloud, turn on “YouTube Data API v3” for its project, and allow it in the key’s restrictions.',
    );
  return new BadGatewayException(`YouTube refused: ${plain(error?.message ?? String(status))}`);
}
