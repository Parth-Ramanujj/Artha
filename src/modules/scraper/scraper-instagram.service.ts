import { type ChildProcess, spawn } from 'child_process';
import { existsSync } from 'fs';
import { resolve } from 'path';
import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createLogger } from '../../common/services/logger.service';

/** What can be asked: the scraper's path, and the parameter it takes the text in (none for trending). */
const KINDS = {
  profile: ['/users/profile', 'user'],
  posts: ['/users/posts', 'user'],
  reels: ['/users/reels', 'user'],
  similar: ['/users/similar', 'user'],
  highlights: ['/users/highlights', 'user'],
  stories: ['/highlights/items', 'highlight'],
  post: ['/posts/details', 'post'],
  comments: ['/posts/comments', 'post'],
  search: ['/search/keywords', 'query'],
  accounts: ['/search/accounts', 'query'],
  location: ['/locations/posts', 'location'],
  song: ['/audio/reels', 'audio'],
  trending: ['/explore/trending', null],
} as const;
export type InstagramKind = keyof typeof KINDS;
export const INSTAGRAM_KINDS = Object.keys(KINDS) as InstagramKind[];

/** What to type instead, when the scraper cannot read the text. */
const HINTS = {
  user: 'That is not an Instagram username. Type it in English letters, like natgeo, or paste the profile link.',
  post: 'That is not a post or reel. Paste its link, like https://www.instagram.com/reel/...',
  highlight: 'That is not a highlight. Open it from the Highlights of an account.',
  query: 'Type one or more words to search.',
  location: 'That is not a place. Type its name, or paste its Instagram link.',
  audio: 'That is not a song. Type its name, or paste its Instagram link.',
};

const LOCAL_URL = 'http://127.0.0.1:8790';
const ROOT = resolve(__dirname, '../../..');
const TIMEOUT_MS = 60_000;
/** The first start on a PC also installs the Python packages. */
const START_MS = 90_000;

/**
 * Public Instagram data without a login, from the Python service in `instagram-scraper/`. It is started here when
 * it is first needed, unless INSTAGRAM_SCRAPER_URL says it runs elsewhere. Nothing is stored.
 */
@Injectable()
export class ScraperInstagramService {
  private readonly logger = createLogger('ScraperInstagramService');
  private child?: ChildProcess;
  private starting?: Promise<void>;

  async get(kind: string, text?: string, cursor?: string): Promise<Record<string, unknown>> {
    if (!Object.hasOwn(KINDS, kind)) throw new BadRequestException(`kind must be one of ${INSTAGRAM_KINDS.join(', ')}`);
    const [path, param] = KINDS[kind as InstagramKind];
    const value = text?.trim();
    if (param && !value) throw new BadRequestException('Type what to look for');

    const url = new URL(path, process.env.INSTAGRAM_SCRAPER_URL || LOCAL_URL);
    if (param && value) url.searchParams.set(param, value);
    if (cursor) url.searchParams.set('cursor', cursor);

    let answer = await this.ask(url);
    if (!answer) {
      await (this.starting ??= this.start().finally(() => (this.starting = undefined)));
      answer = await this.ask(url);
    }
    if (!answer) throw new ServiceUnavailableException('The Instagram service stopped. Try again.');
    const { status, body } = answer;
    if (status === 200) return body;

    const message = typeof body.error === 'string' ? body.error : 'Instagram gave no answer';
    if (status === 404) throw new NotFoundException(`${message}. It may be deleted, private or spelled differently.`);
    if (status === 400 && cursor) throw new BadRequestException('This list has expired. Press Get to load it again.');
    if (status === 400) throw new BadRequestException(param ? HINTS[param] : message);
    this.logger.warn(`Instagram ${kind} failed: ${message}`);
    throw new BadGatewayException(
      /logged-in|login/i.test(message)
        ? 'Instagram shows this only to logged-in users, so it cannot be read here.'
        : 'Instagram is refusing requests from this connection for now. Wait 10 minutes and try again.',
    );
  }

  /** Undefined when nothing listens there. */
  private async ask(url: URL): Promise<{ status: number; body: Record<string, unknown> } | undefined> {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    } catch (err) {
      this.logger.warn(`Instagram service did not answer: ${err instanceof Error ? err.message : String(err)}`);
      if ((err as { name?: string }).name === 'TimeoutError')
        throw new ServiceUnavailableException('Instagram took too long to answer. Try again in a minute.');
      return undefined;
    }
  }

  private async start(): Promise<void> {
    if (process.env.INSTAGRAM_SCRAPER_URL)
      throw new ServiceUnavailableException('The Instagram service does not answer. Check INSTAGRAM_SCRAPER_URL.');
    if (!existsSync(resolve(ROOT, 'instagram-scraper/run.py')))
      throw new ServiceUnavailableException('Instagram research is not set up on this server.');

    if (!this.child) {
      this.logger.log('Starting the Instagram service');
      const child = spawn(process.execPath, [resolve(ROOT, 'scripts/instagram-scraper.mjs')], {
        // The script stops when this stdin closes, so it never outlives the API.
        stdio: ['pipe', 'inherit', 'inherit'],
        env: { ...process.env, INSTAGRAM_SCRAPER_CHILD: '1' },
        windowsHide: true,
      });
      child.once('error', () => (this.child = undefined));
      child.once('exit', () => (this.child = undefined));
      this.child = child;
    }
    for (const until = Date.now() + START_MS; Date.now() < until;) {
      await new Promise(done => setTimeout(done, 300));
      const up = await fetch(`${LOCAL_URL}/health`, { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
      if (up?.ok) return;
      if (!this.child)
        throw new ServiceUnavailableException(
          'The Instagram service could not start. It needs Python 3.10 or newer (python.org) and, the first time, internet.',
        );
    }
    throw new ServiceUnavailableException('The Instagram service is still being set up. Try again in a minute.');
  }
}
