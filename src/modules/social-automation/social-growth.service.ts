import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ZipArchive } from 'archiver';
import type { Writable } from 'node:stream';
import { MoreThan, Repository } from 'typeorm';
import { loadRemoteMediaBuffer } from '../../common/media/load-remote-media';
import { csvCell } from '../../common/utils/csv';
import { SocialAccount, SocialHashtagSearch } from './entities/social-automation.entity';
import {
  type DiscoveredAccount,
  type DiscoveredPost,
  type HashtagPost,
  MetaGraphService,
  type PublicAccount,
} from './services/meta-graph.service';
import { cleanUsernames, readProfile } from './social-content.service';

/** Columns of the posts CSV, in order. */
const POST_COLUMNS = [
  'username',
  'post_id',
  'media_type',
  'caption',
  'like_count',
  'comments_count',
  'timestamp',
  'permalink',
  'media_url',
] as const;

/** The posts as CSV, one row per post; captions are written so a spreadsheet will not run them as formulas. */
export function postsCsv(username: string, posts: DiscoveredPost[]): string {
  const rows = posts.map(p =>
    [
      csvCell(username),
      csvCell(p.id),
      csvCell(p.mediaType),
      csvCell(p.caption),
      p.likeCount ?? '',
      p.commentsCount ?? '',
      csvCell(p.timestamp),
      csvCell(p.permalink),
      csvCell(p.mediaUrl),
    ].join(','),
  );
  return [POST_COLUMNS.join(','), ...rows].join('\n');
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
};
/** Stop adding media to one ZIP past this size; the post data is always included. */
const ZIP_MEDIA_MAX_BYTES = 1024 * 1024 * 1024;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const WEEK_MS = 7 * 24 * 3600_000;
/** Meta: 30 different hashtags per Instagram account in a rolling 7 days. */
export const HASHTAG_LIMIT = 30;

const avg = (xs: (number | null)[]): number | null => {
  const known = xs.filter((x): x is number => typeof x === 'number');
  return known.length ? Math.round(known.reduce((a, b) => a + b, 0) / known.length) : null;
};

/** Benchmark numbers from Business Discovery's public counts and recent posts. */
export function benchmark(a: PublicAccount) {
  const times = a.posts.map(p => Date.parse(p.timestamp)).filter(t => !Number.isNaN(t));
  const spanWeeks = times.length >= 2 ? (Math.max(...times) - Math.min(...times)) / WEEK_MS : 0;
  const avgLikes = avg(a.posts.map(p => p.likes));
  const avgComments = avg(a.posts.map(p => p.comments));
  return {
    username: a.username,
    name: a.name ?? null,
    followers: a.followersCount,
    posts: a.mediaCount,
    avgLikes,
    avgComments,
    /** (likes + comments) per post per 100 followers. */
    engagementRate:
      a.followersCount && avgLikes !== null
        ? Math.round(((avgLikes + (avgComments ?? 0)) / a.followersCount) * 10_000) / 100
        : null,
    postsPerWeek: spanWeeks > 0 ? Math.round(((times.length - 1) / spanWeeks) * 10) / 10 : null,
  };
}

/** Lower case, no #, letters/digits/_ only (Instagram's hashtag characters). */
export function cleanHashtag(input: string): string | null {
  const tag = input.trim().replace(/^#/, '').toLowerCase();
  return /^[\p{L}\p{M}\p{N}_]{1,100}$/u.test(tag) ? tag : null;
}

/** Hashtags used alongside the searched one in its top posts, most used first. */
export function relatedHashtags(posts: HashtagPost[], searched: string, max = 15): { tag: string; posts: number }[] {
  const counts = new Map<string, number>();
  for (const p of posts) {
    const tags = new Set((p.caption ?? '').toLowerCase().match(/#[\p{L}\p{M}\p{N}_]+/gu) ?? []);
    for (const t of tags) if (t.slice(1) !== searched) counts.set(t.slice(1), (counts.get(t.slice(1)) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([tag, n]) => ({ tag, posts: n }));
}

/**
 * Competitor benchmarking and hashtag ideas through Meta's official APIs only (Business Discovery and
 * Hashtag Search). Nothing is scraped. Both are read-only and need a Facebook Login connection.
 */
@Injectable()
export class SocialGrowthService {
  private readonly logger = new Logger(SocialGrowthService.name);

  constructor(
    @InjectRepository(SocialAccount, 'data') private readonly accountRepo: Repository<SocialAccount>,
    @InjectRepository(SocialHashtagSearch, 'data') private readonly hashtagRepo: Repository<SocialHashtagSearch>,
    private readonly metaGraph: MetaGraphService,
  ) {}

  private async account(businessId: string, accountId: string): Promise<SocialAccount> {
    const account = await this.accountRepo
      .createQueryBuilder('a')
      .addSelect('a.accessToken')
      .where('a.id = :accountId AND a.businessId = :businessId AND a.platform = :p', {
        accountId,
        businessId,
        p: 'instagram',
      })
      .getOne();
    if (!account) throw new NotFoundException('Account not found');
    return account;
  }

  /** The competitors saved in the account's content profile, each benchmarked; one failure doesn't stop the rest. */
  async competitors(businessId: string, accountId: string) {
    const account = await this.account(businessId, accountId);
    const names = readProfile(account.contentProfile).competitors ?? [];
    const rows = [];
    for (const username of names) {
      try {
        rows.push({
          ...benchmark(await this.metaGraph.businessDiscovery(account.accountId, username, account.accessToken)),
          error: null,
        });
      } catch (err) {
        // Personal accounts and private ones are not visible to Business Discovery.
        rows.push({ username, error: errMsg(err) });
      }
    }
    return { competitors: rows };
  }

  /**
   * Profile and public posts of any Instagram Business/Creator account, looked up through the connected
   * account (Business Discovery). Nothing is saved: personal or private accounts only return an error.
   */
  async instagramPosts(businessId: string, accountId: string, input: string, max?: number) {
    const [username] = cleanUsernames([input]);
    if (!username) throw new BadRequestException('Enter one Instagram username: letters, numbers, . or _');
    const account = await this.account(businessId, accountId);
    try {
      return await this.metaGraph.businessDiscoveryPosts(account.accountId, username, account.accessToken, max);
    } catch (err) {
      const message = errMsg(err);
      this.logger.warn(`Business Discovery of @${username} failed for ${account.accountName}: ${message}`);
      throw new BadRequestException(
        /cannot be found|cannot find|does not exist|invalid user|2207013/i.test(message)
          ? `@${username} was not found, or it is a personal, private or age-restricted account. Meta's API only shows public Business and Creator accounts. (${message})`
          : message,
      );
    }
  }

  /**
   * A ZIP of the looked-up posts: posts.json, posts.csv and every photo and video Meta gives a link for.
   * A file that fails to download is listed in errors.txt instead of stopping the ZIP.
   */
  async writePostsZip(found: DiscoveredAccount, out: Writable): Promise<void> {
    const zip = new ZipArchive({ zlib: { level: 6 } });
    zip.on('error', (err: Error) => {
      this.logger.error(`Instagram posts ZIP failed: ${err.message}`);
      out.destroy(err);
    });
    zip.on('warning', (err: Error) => this.logger.warn(`Instagram posts ZIP: ${err.message}`));
    zip.pipe(out);
    // Wait until each file is written before downloading the next, so one large account never sits in memory.
    const add = (data: Buffer | string, name: string) =>
      new Promise<void>((resolve, reject) => {
        const done = (err?: Error) => {
          zip.off('entry', ok);
          zip.off('error', done);
          if (err) reject(err);
          else resolve();
        };
        const ok = () => done();
        zip.once('entry', ok);
        zip.once('error', done);
        zip.append(data, { name });
      });
    const prefix = found.username;
    await add(JSON.stringify(found, null, 2), `${prefix}/${prefix}_posts.json`);
    await add(postsCsv(found.username, found.posts), `${prefix}/${prefix}_posts.csv`);

    const errors: string[] = [];
    let bytes = 0;
    let n = 0;
    for (const post of found.posts) {
      const files = post.children.length ? post.children : [{ id: post.id, mediaUrl: post.mediaUrl }];
      for (const [i, file] of files.entries()) {
        if (out.destroyed) return; // the browser gave up: stop downloading
        if (!file.mediaUrl) {
          errors.push(`${post.permalink ?? post.id}: Meta gave no media link (only the post link works)`);
          continue;
        }
        if (bytes > ZIP_MEDIA_MAX_BYTES) {
          errors.push(`${post.permalink ?? post.id}: left out, the ZIP reached 1 GB of media`);
          continue;
        }
        try {
          const media = await loadRemoteMediaBuffer(file.mediaUrl);
          bytes += media.data.length;
          const date = (post.timestamp ?? '').slice(0, 10) || 'undated';
          const ext = EXT[media.mimetype.split(';')[0]] ?? 'bin';
          const part = files.length > 1 ? `_${i + 1}` : '';
          await add(media.data, `${prefix}/media/${String(++n).padStart(4, '0')}_${date}_${post.id}${part}.${ext}`);
        } catch (err) {
          errors.push(`${post.permalink ?? post.id}: ${errMsg(err)}`);
        }
      }
    }
    if (errors.length) await add(errors.join('\n'), `${prefix}/errors.txt`);
    await zip.finalize().catch(() => undefined);
  }

  /** Hashtags looked up in the last 7 days, and how many of Meta's 30 slots are used. */
  async hashtagUsage(businessId: string, accountId: string, now = new Date()) {
    const account = await this.account(businessId, accountId);
    const used = await this.hashtagRepo.find({
      where: { accountId: account.id, firstSearchedAt: MoreThan(new Date(now.getTime() - WEEK_MS)) },
      order: { firstSearchedAt: 'ASC' },
    });
    return {
      limit: HASHTAG_LIMIT,
      used: used.length,
      hashtags: used.map(h => ({
        hashtag: h.hashtag,
        firstSearchedAt: h.firstSearchedAt,
        freesAt: new Date(h.firstSearchedAt.getTime() + WEEK_MS),
      })),
    };
  }

  /**
   * Top posts of a hashtag and the hashtags used with it. A new hashtag takes one of 30 slots for 7 days;
   * the slot is taken before calling Meta, because a failed call may still count there.
   */
  async hashtag(businessId: string, accountId: string, input: string, now = new Date()) {
    const tag = cleanHashtag(input);
    if (!tag) throw new BadRequestException('Enter one hashtag: letters, numbers or _');
    const account = await this.account(businessId, accountId);
    const since = new Date(now.getTime() - WEEK_MS);
    let row = await this.hashtagRepo.findOne({ where: { accountId: account.id, hashtag: tag } });
    if (!row || row.firstSearchedAt <= since) {
      // shortcut: two different new hashtags at once at 29 used could both pass; fine for one agency user.
      const used = await this.hashtagRepo.count({ where: { accountId: account.id, firstSearchedAt: MoreThan(since) } });
      if (used >= HASHTAG_LIMIT) {
        throw new BadRequestException(
          `Meta allows ${HASHTAG_LIMIT} different hashtags per 7 days and all are used. Search one of this week's hashtags again, or wait for a slot to free up.`,
        );
      }
      row = await this.hashtagRepo.save({
        ...(row ?? { businessId, accountId: account.id, hashtag: tag, hashtagId: null }),
        firstSearchedAt: now,
        lastSearchedAt: now,
      });
    }
    let found: Awaited<ReturnType<MetaGraphService['hashtagTopMedia']>>;
    try {
      found = await this.metaGraph.hashtagTopMedia(account.accountId, tag, account.accessToken, row.hashtagId);
    } catch (err) {
      this.logger.warn(`Hashtag #${tag} lookup failed for ${account.accountName}: ${errMsg(err)}`);
      throw new BadRequestException(errMsg(err));
    }
    const posts = [...found.posts]
      .sort((a, b) => (b.likes ?? 0) + (b.comments ?? 0) - ((a.likes ?? 0) + (a.comments ?? 0)))
      .slice(0, 12);
    const result = {
      hashtag: tag,
      avgLikes: avg(found.posts.map(p => p.likes)),
      avgComments: avg(found.posts.map(p => p.comments)),
      related: relatedHashtags(found.posts, tag),
      posts,
    };
    await this.hashtagRepo.update(row.id, {
      hashtagId: found.hashtagId,
      lastSearchedAt: now,
      result: JSON.stringify(result),
    });
    return result;
  }
}
