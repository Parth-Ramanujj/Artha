import { createHmac, randomBytes } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { constantTimeEqual } from '../../common/security/constantTimeEqual';
import { createLogger } from '../../common/services/logger.service';
import { Integration, IntegrationStatus } from '../integrations/entities/integration.entity';
import { assertSecretsEncrypted } from '../social-automation/entities/secret.transformer';
import { metaRead, num, str, type MetaList } from './meta-read';

export const THREADS_KINDS = ['profile', 'posts', 'search'] as const;
type ThreadsKind = (typeof THREADS_KINDS)[number];

type Item = Record<string, unknown>;
/** The saved login. `accessToken` is encrypted in the database (configTransformer). */
interface Login {
  accessToken: string;
  expiresAt: string;
}

/** Not in IntegrationType: only the sign-in here makes one, never the Integrations page. */
const TYPE = 'threads';
const HOST = 'https://graph.threads.com';
const DAY = 86_400_000;
const SIGN_IN_MS = 10 * 60_000;
const SCOPES = 'threads_basic,threads_keyword_search,threads_profile_discovery';
const PROFILE_FIELDS =
  'username,name,profile_picture_url,biography,is_verified,follower_count,likes_count,replies_count,reposts_count,views_count';
const POST_FIELDS = 'id,permalink,text,timestamp,username,media_type,is_quote_post';

/** The name in "@name", "name" or a link to a profile or post; null for anything else. */
export function threadsName(text: string): string | null {
  const typed = text.trim();
  const link = /^(?:https?:\/\/)?(?:www\.)?threads\.(?:com|net)\/@([^/?#]*)/i.exec(typed);
  const name = link ? link[1] : typed.replace(/^@/, '');
  return /^\w[\w.]{0,29}$/.test(name) ? name : null;
}

const profileView = (p: Item) => ({
  username: str(p.username) ?? '',
  name: str(p.name),
  link: `https://www.threads.com/@${str(p.username) ?? ''}`,
  bio: str(p.biography),
  picture: str(p.profile_picture_url),
  verified: p.is_verified === true,
  followers: num(p.follower_count),
  /** Of the last 7 days, not of all time. */
  week: {
    views: num(p.views_count),
    likes: num(p.likes_count),
    replies: num(p.replies_count),
    reposts: num(p.reposts_count),
  },
});

const postView = (p: Item) => ({
  id: str(p.id) ?? '',
  link: str(p.permalink),
  text: str(p.text),
  created_at: str(p.timestamp),
  username: str(p.username) ?? '',
  media: str(p.media_type),
  is_quote: p.is_quote_post === true,
});

/**
 * Public Threads data from Meta's own API, through the business's own Threads login. It needs Meta's approval: before
 * that a search finds only the login's own posts, and a profile only @meta, @threads, @instagram and @facebook.
 * Steps: https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/app-review. Only the login is stored.
 */
@Injectable()
export class ScraperThreadsService {
  private readonly logger = createLogger('ScraperThreadsService');
  /** Sign-ins under way. shortcut: in memory, so a restart ends them; share it if Artha runs on more than one server. */
  private readonly pending = new Map<
    string,
    { businessId: string; redirectUri: string; returnTo: string; until: number }
  >();

  constructor(@InjectRepository(Integration, 'data') private readonly repo: Repository<Integration>) {}

  /** Threads' own page that asks for permission. `state` goes in a cookie too, so only this browser can finish. */
  connectUrl(businessId: string, redirectUri: string, returnTo: string): { url: string; state: string } {
    const { id } = this.app();
    assertSecretsEncrypted();
    const now = Date.now();
    for (const [key, p] of this.pending) if (p.until < now) this.pending.delete(key);
    const state = randomBytes(24).toString('base64url');
    this.pending.set(state, { businessId, redirectUri, returnTo, until: now + SIGN_IN_MS });
    const query = new URLSearchParams({
      client_id: id,
      redirect_uri: redirectUri,
      scope: SCOPES,
      response_type: 'code',
      state,
    });
    return { url: `https://threads.com/oauth/authorize?${query}`, state };
  }

  /** Finishes the sign-in: one Threads login per business, a new one takes the place of the old. */
  async finish(code: string, state: string): Promise<{ returnTo: string }> {
    const started = this.pending.get(state);
    this.pending.delete(state);
    if (!started || started.until < Date.now())
      throw new BadRequestException('This sign-in has expired. Press Connect Threads again.');
    const { id, secret } = this.app();
    const short = await metaRead<Item>('Threads', `${HOST}/oauth/access_token`, {
      method: 'POST',
      body: new URLSearchParams({
        client_id: id,
        client_secret: secret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: started.redirectUri,
      }),
    });
    const config = await this.longLived('access_token', {
      grant_type: 'th_exchange_token',
      client_secret: secret,
      access_token: str(short.access_token) ?? '',
    });
    // The first answer's user_id is a number too long for JavaScript; this one is text.
    const me = await this.read<Item>(config.accessToken, 'me', { fields: 'id,username' });
    const { businessId } = started;
    await this.repo.save(
      this.repo.create({
        ...(await this.saved(businessId)),
        businessId,
        type: TYPE,
        name: `Threads @${str(me.username) ?? ''}`,
        status: IntegrationStatus.CONNECTED,
        config: { ...config },
        metadata: { userId: str(me.id) },
        enabled: true,
        lastError: null,
      }),
    );
    return { returnTo: started.returnTo };
  }

  /** Whose login is used, asked from Threads each time, so a login that has ended shows at once. */
  async account(businessId: string): Promise<{ username: string; name: string | null; picture: string | null } | null> {
    this.app();
    const row = await this.saved(businessId);
    if (!row) return null;
    const me = await this.read<Item>(await this.token(row), 'me', {
      fields: 'username,name,threads_profile_picture_url',
    });
    return { username: str(me.username) ?? '', name: str(me.name), picture: str(me.threads_profile_picture_url) };
  }

  async disconnect(businessId: string): Promise<void> {
    await this.repo.delete({ businessId, type: TYPE });
  }

  /** Meta's own message that a person removed Artha, or wants their data deleted. Returns the number of the request. */
  async forget(signed: unknown): Promise<string> {
    const [signature, payload] = typeof signed === 'string' ? signed.split('.') : [];
    // Meta's page does not say which of the app's two secrets signs it.
    const secrets = [process.env.THREADS_APP_SECRET, process.env.META_RESEARCH_APP_SECRET].flatMap(
      s => s?.trim() || [],
    );
    const real =
      signature &&
      payload &&
      secrets.some(s =>
        constantTimeEqual(signature.replace(/=+$/, ''), createHmac('sha256', s).update(payload).digest('base64url')),
      );
    if (!real) throw new BadRequestException('signed_request is not from Meta');
    const { user_id: userId } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      user_id?: string | number;
    };
    const rows = (await this.repo.find({ where: { type: TYPE } })).filter(
      r => userId && r.metadata?.userId === String(userId),
    );
    if (rows.length) await this.repo.remove(rows);
    const code = randomBytes(8).toString('hex');
    this.logger.log(`Meta asked to delete a Threads login: ${rows.length} deleted, code ${code}`);
    return code;
  }

  async get(businessId: string, kind: string, q: string, cursor?: string) {
    if (!THREADS_KINDS.includes(kind as ThreadsKind))
      throw new BadRequestException(`kind must be one of: ${THREADS_KINDS.join(', ')}`);
    const words = q.trim();
    const username = kind === 'search' ? '' : threadsName(q);
    if (username === null)
      throw new BadRequestException('Type the @name of a Threads profile, or paste its threads.com link.');
    if (!words) throw new BadRequestException('Type a word to search.');
    const row = await this.saved(businessId);
    if (!row) throw new NotFoundException('Threads is not connected yet. Press Connect Threads.');
    const token = await this.token(row);

    if (kind === 'profile')
      return {
        profile: profileView(await this.read<Item>(token, 'profile_lookup', { username, fields: PROFILE_FIELDS })),
      };
    if (kind === 'posts') {
      const list = await this.read<MetaList<Item>>(token, 'profile_posts', {
        username,
        fields: POST_FIELDS,
        limit: '50',
        ...(cursor && { after: cursor }),
      });
      const posts = (list.data ?? []).map(postView);
      return { posts, next_cursor: (posts.length && list.paging?.cursors?.after) || null };
    }
    // Meta describes no second page for a search: 100 is all it gives.
    const found = await this.read<MetaList<Item>>(token, 'keyword_search', {
      q: words,
      search_type: 'RECENT',
      fields: POST_FIELDS,
      limit: '100',
    });
    return { posts: (found.data ?? []).map(postView), next_cursor: null };
  }

  private saved(businessId: string) {
    return this.repo.findOne({ where: { businessId, type: TYPE } });
  }

  /** The login's token, renewed for 60 more days once half of its 60 are gone. An unused login ends by itself. */
  private async token(row: Integration): Promise<string> {
    const { accessToken, expiresAt } = row.config as unknown as Login;
    if (Date.parse(expiresAt) - Date.now() > 30 * DAY) return accessToken;
    try {
      const config = await this.longLived('refresh_access_token', {
        grant_type: 'th_refresh_token',
        access_token: accessToken,
      });
      await this.repo.save({ ...row, config: { ...config } });
      return config.accessToken;
    } catch {
      // Already logged. The old one works until its own last day, and then Threads says so.
      return accessToken;
    }
  }

  private async longLived(path: string, query: Record<string, string>): Promise<Login> {
    const answer = await metaRead<Item>('Threads', `${HOST}/${path}?${new URLSearchParams(query)}`);
    const accessToken = str(answer.access_token);
    if (!accessToken) throw new ServiceUnavailableException('Threads gave no login. Press Connect Threads again.');
    return { accessToken, expiresAt: new Date(Date.now() + (num(answer.expires_in) ?? 0) * 1000).toISOString() };
  }

  private read<T>(token: string, path: string, params: Record<string, string>): Promise<T> {
    return metaRead<T>('Threads', `${HOST}/v1.0/${path}?${new URLSearchParams({ ...params, access_token: token })}`);
  }

  private app(): { id: string; secret: string } {
    const id = process.env.THREADS_APP_ID?.trim();
    const secret = process.env.THREADS_APP_SECRET?.trim();
    if (!id || !secret)
      throw new ServiceUnavailableException(
        'Threads is not set up yet. It needs a Meta app, saved on the server as THREADS_APP_ID and THREADS_APP_SECRET.',
      );
    return { id, secret };
  }
}
