import type {
  InstagramComment,
  InstagramKind,
  InstagramMedia,
  InstagramResult,
  InstagramUser,
} from '../../types/instagram';
import { escapeCsvCell } from '../../utils/csv.ts';

export const INSTAGRAM_KINDS: Array<{ id: InstagramKind; label: string; input: string; example: string }> = [
  { id: 'profile', label: 'Profile', input: 'Username', example: '@natgeo' },
  { id: 'posts', label: 'All posts', input: 'Username', example: '@natgeo' },
  { id: 'reels', label: 'All reels', input: 'Username', example: '@natgeo' },
  { id: 'search', label: 'Hashtag or keyword', input: 'Words to search', example: 'health insurance india' },
  { id: 'accounts', label: 'Find accounts', input: 'Name or topic', example: 'insurance agent' },
  { id: 'post', label: 'One post or reel', input: 'Post link', example: 'https://www.instagram.com/reel/…' },
  { id: 'comments', label: 'Comments', input: 'Post link', example: 'https://www.instagram.com/reel/…' },
  { id: 'commenters', label: 'Commenters', input: 'Username', example: '@natgeo' },
  { id: 'followers', label: 'My followers', input: '', example: '' },
  { id: 'similar', label: 'Similar accounts', input: 'Username', example: '@natgeo' },
  { id: 'highlights', label: 'Highlights', input: 'Username', example: '@natgeo' },
  { id: 'location', label: 'Posts from a place', input: 'Place name or link', example: 'Ahmedabad' },
  { id: 'song', label: 'Reels with a song', input: 'Song name or link', example: 'Kesariya' },
  { id: 'trending', label: 'Trending now', input: '', example: '' },
];

/** What each Instagram link is a link to, by the start of its path. */
const LINKS: Array<[RegExp, InstagramKind]> = [
  [/^\/explore\/locations\/\d/, 'location'],
  [/^\/reels\/audio\/\d/, 'song'],
  [/^\/stories\/highlights\/\d/, 'stories'],
  [/^\/(explore\/tags|popular)\/[^/]/, 'search'],
  [/^\/([^/]+\/)?(p|reels?|tv)\/[\w-]*[A-Za-z_-][\w-]*/, 'post'],
  [/^\/share\/(p|reel)\//, 'post'],
];
const ABOUT_A_POST: InstagramKind[] = ['post', 'comments'];
export const ABOUT_AN_ACCOUNT: InstagramKind[] = ['profile', 'posts', 'reels', 'commenters', 'similar', 'highlights'];

/** The question to ask for this text: a pasted link says itself what it is, whatever was chosen in the form. */
export function kindFor(kind: InstagramKind, text: string): InstagramKind {
  const path = /^(?:https?:\/\/)?(?:[\w-]+\.)?instagram\.com(\/[^?#]*)/i.exec(text.trim())?.[1];
  if (!path || path === '/') return kind;
  const link = LINKS.find(([pattern]) => pattern.test(path))?.[1] ?? 'profile';
  if (link === 'post' && kind === 'commenters') return 'comments';
  const fits = link === 'post' ? ABOUT_A_POST : link === 'profile' ? ABOUT_AN_ACCOUNT : [link];
  return fits.includes(kind) ? kind : link;
}

/** The posts in an answer, whatever list they came in. */
export const mediaOf = (kind: InstagramKind, r: InstagramResult): InstagramMedia[] =>
  kind === 'post' ? [r as InstagramMedia] : (r.posts ?? r.reels ?? r.items ?? []);

/** Two pages as one answer. Instagram can repeat a post on the next page, so each id is kept once. */
export function mergePages(first: InstagramResult, next: InstagramResult): InstagramResult {
  const join = <T extends { id: string }>(a: T[] = [], b?: T[]) => {
    const seen = new Set(a.map(x => x.id));
    return b && [...a, ...b.filter(x => !seen.has(x.id))];
  };
  return {
    ...first,
    posts: join(first.posts, next.posts),
    reels: join(first.reels, next.reels),
    comments: join(first.comments, next.comments),
    next_cursor: next.next_cursor,
  };
}

/** A big account has more comments than anyone can wait for: the newest of each post, and a pause after each run. */
export const POST_COMMENTS = 100;
const RUN_COMMENTS = 1000;

type Ask = (kind: InstagramKind, text: string, cursor?: string) => Promise<InstagramResult>;

async function newestComments(ask: Ask, post: string): Promise<InstagramComment[]> {
  let read = await ask('comments', post);
  let before = 0;
  while (read.next_cursor && read.comments && read.comments.length > before && read.comments.length < POST_COMMENTS) {
    before = read.comments.length;
    read = mergePages(read, await ask('comments', post, read.next_cursor));
  }
  return (read.comments ?? []).map(c => ({ ...c, post }));
}

/**
 * The comments under an account's posts, with the posts read so far, after each post. Give the last answer back to go
 * on where it stopped. One post that cannot be read is passed over; two in a row means Instagram is refusing.
 */
export async function* commentsUnderPosts(ask: Ask, account: string, from?: InstagramResult) {
  let now: InstagramResult = from ?? { posts: [], comments: [] };
  const pause = (now.comments?.length ?? 0) + RUN_COMMENTS;
  let refused = 0;
  let refusedOn: string | null | undefined;
  do {
    const page = await ask('posts', account, now.next_cursor ?? undefined);
    now = { ...now, user: page.user, is_private: page.is_private, unfinished: true };
    for (const post of page.posts ?? []) {
      if (now.posts?.some(p => p.id === post.id)) continue;
      if ((now.comments?.length ?? 0) >= pause) return;
      const others = now.skipped?.filter(id => id !== post.id);
      try {
        const comments = post.link && post.stats?.comment_count !== 0 ? await newestComments(ask, post.link) : [];
        now = { ...mergePages(now, { posts: [post], comments }), next_cursor: now.next_cursor, skipped: others };
        refused = 0;
      } catch (err) {
        if ((err as { status?: number }).status !== 404 && ++refused > 1) {
          // Going on starts at the page of the first refused post, so that one is asked for again too.
          yield { ...now, next_cursor: refusedOn };
          throw err;
        }
        refusedOn = now.next_cursor;
        now = { ...now, skipped: [...(others ?? []), post.id] };
      }
      yield now;
    }
    now = { ...now, next_cursor: page.next_cursor, unfinished: !!page.next_cursor };
    yield now;
  } while (now.unfinished);
}

export interface Commenter {
  user: InstagramUser;
  comments: number;
  posts: Set<string | undefined>;
  latest: InstagramComment;
}

/** Who wrote these comments, most comments first, without the account itself. */
export function commentersOf(r: InstagramResult): Commenter[] {
  const people = new Map<string, Commenter>();
  for (const c of r.comments ?? []) {
    const name = c.user?.username;
    if (!c.user || !name || name === r.user?.username) continue;
    const known = people.get(name);
    if (!known) {
      people.set(name, { user: c.user, comments: 1, posts: new Set([c.post]), latest: c });
      continue;
    }
    known.comments++;
    known.posts.add(c.post);
    if ((c.created_at ?? '') > (known.latest.created_at ?? '')) known.latest = c;
  }
  return [...people.values()].sort(
    (a, b) => b.comments - a.comments || (b.latest.created_at ?? '').localeCompare(a.latest.created_at ?? ''),
  );
}

/** What is on screen as a CSV: comments, the people who wrote them, followers, accounts, or posts. */
export function instagramCsv(kind: InstagramKind, r: InstagramResult): string {
  let rows: unknown[][];
  if (kind === 'commenters') {
    rows = [['username', 'name', 'verified', 'comments', 'posts', 'latest_date', 'latest_comment', 'link']];
    for (const { user: u, comments, posts, latest } of commentersOf(r))
      rows.push([u.username, u.full_name, u.is_verified, comments, posts.size, latest.created_at, latest.text, u.link]);
  } else if (r.followers) {
    rows = [['username', 'followed_at', 'link']];
    for (const f of r.followers) rows.push([f.username, f.followed_at, f.link]);
  } else if (r.comments) {
    rows = [['date', 'username', 'likes', 'comment']];
    for (const c of r.comments) rows.push([c.created_at, c.user?.username, c.like_count, c.text]);
  } else if (r.similar_users || kind === 'profile') {
    rows = [['username', 'name', 'verified', 'followers', 'posts', 'bio', 'link']];
    if (kind === 'profile')
      rows.push([r.username, r.full_name, r.is_verified, r.follower_count, r.post_count, r.biography, r.link]);
    for (const u of r.similar_users ?? []) rows.push([u.username, u.full_name, u.is_verified, '', '', '', u.link]);
  } else {
    rows = [['date', 'username', 'type', 'plays', 'likes', 'comments', 'song', 'caption', 'link', 'video']];
    for (const m of mediaOf(kind, r)) {
      const s = m.stats;
      const counts = [s?.play_count, s?.like_count, s?.comment_count];
      const about = [m.audio?.title, m.caption, m.link, m.video?.link];
      rows.push([m.published_at, m.owner?.username, m.product_type ?? m.type, ...counts, ...about]);
    }
  }
  return rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n');
}

/** The browser's "Failed to fetch", or the dev server's bare "HTTP 5xx", is Artha being off, not Instagram. */
export function askError(err: unknown): string {
  const message = err instanceof Error ? err.message : 'Could not read Instagram';
  return err instanceof TypeError || /^HTTP 5\d\d$/.test(message)
    ? 'Artha itself is not answering. Wait a minute and try again. If it runs on this computer, check that it is started.'
    : message;
}

/** Only web links: the text comes from other people's profiles. */
export const webLink = (url?: string | null) => (url && /^https?:\/\//i.test(url) ? url : undefined);
