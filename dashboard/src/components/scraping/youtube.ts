import type { YoutubeComment, YoutubeKind, YoutubeResult } from '../../types/youtube';
import { escapeCsvCell } from '../../utils/csv.ts';

const CHANNEL_OR_VIDEO = { input: '@handle or link', example: '@YouTube' };

export const YOUTUBE_KINDS: Array<{ id: YoutubeKind; label: string; input: string; example: string }> = [
  { id: 'channel', label: 'Channel', ...CHANNEL_OR_VIDEO },
  { id: 'videos', label: 'All videos', ...CHANNEL_OR_VIDEO },
  { id: 'comments', label: 'Comments', input: 'Video link, or @handle for all videos', example: 'https://youtu.be/…' },
  { id: 'commenters', label: 'Commenters', input: '@handle, or a video link', example: '@YouTube' },
  { id: 'channels', label: 'Find channels', input: 'Name or topic', example: 'insurance agent' },
];

/** Two pages as one answer. A new comment moves the pages, so one can come twice: each id is kept once. */
export function mergePages(first: YoutubeResult, next: YoutubeResult): YoutubeResult {
  const join = <T extends { id: string }>(a: T[] = [], b?: T[]) => {
    const seen = new Set(a.map(x => x.id));
    return b && [...a, ...b.filter(x => !seen.has(x.id))];
  };
  return {
    ...first,
    videos: join(first.videos, next.videos),
    comments: join(first.comments, next.comments),
    channels: join(first.channels, next.channels),
    owner: first.owner ?? next.owner,
    next_cursor: next.next_cursor,
  };
}

export type Commenter = YoutubeComment & { author: NonNullable<YoutubeComment['author']> };

/**
 * Each person's latest comment, newest first, without the channel itself. How many each wrote is left out on purpose:
 * YouTube's API rules forbid making new numbers from its data.
 */
export function commentersOf(r: YoutubeResult): Commenter[] {
  const latest = new Map<string, Commenter>();
  for (const c of r.comments ?? []) {
    if (!c.author || c.author.id === r.owner) continue;
    const known = latest.get(c.author.id);
    if (!known || (c.created_at ?? '') > (known.created_at ?? '')) latest.set(c.author.id, { ...c, author: c.author });
  }
  return [...latest.values()].sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
}

/** What someone wrote; a picture is only named, YouTube shows it. */
export const wordsOf = (c: YoutubeComment) => [c.text, c.picture && '(picture)'].filter(Boolean).join(' ');

/** PT1H2M3S as 1:02:03. A live stream has no length. */
export function duration(iso: string | null): string {
  const [, d, h, m, s] = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso ?? '') ?? [];
  const seconds = Number(d ?? 0) * 86400 + Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
  if (!seconds) return '';
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(seconds % 60)}`;
}

/** A leading @ would make the CSV cell start with an apostrophe (escapeCsvCell). */
const bare = (handle: string | null) => handle?.replace(/^@/, '');

/** What is on screen as a CSV: people, comments, videos or channels. */
export function youtubeCsv(kind: YoutubeKind, r: YoutubeResult): string {
  let rows: unknown[][];
  if (kind === 'commenters') {
    rows = [['name', 'channel', 'latest_date', 'latest_comment', 'comment_link']];
    for (const c of commentersOf(r)) rows.push([bare(c.author.name), c.author.link, c.created_at, wordsOf(c), c.link]);
  } else if (r.comments) {
    rows = [['date', 'name', 'channel', 'reply', 'likes', 'comment', 'link']];
    for (const c of r.comments)
      rows.push([c.created_at, bare(c.author?.name ?? null), c.author?.link, c.reply, c.likes, wordsOf(c), c.link]);
  } else if (r.videos) {
    rows = [['date', 'title', 'length', 'views', 'likes', 'comments', 'link', 'description']];
    for (const v of r.videos)
      rows.push([v.published_at, v.title, duration(v.duration), v.views, v.likes, v.comments, v.link, v.description]);
  } else {
    rows = [['name', 'handle', 'subscribers', 'videos', 'views', 'country', 'created', 'link', 'description']];
    for (const c of r.channels ?? (r.channel ? [r.channel] : []))
      rows.push([
        c.title,
        bare(c.handle),
        c.subscribers,
        c.videos,
        c.views,
        c.country,
        c.created_at,
        c.link,
        c.description,
      ]);
  }
  return rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n');
}
