import type { XKind, XResult } from '../../types/x';
import { escapeCsvCell } from '../../utils/csv.ts';

/**
 * Dollars X charges for each record, from docs.x.com/x-api/getting-started/pricing on 2026-12-28. A search also returns
 * who wrote each post, counted here as a person on top of the post.
 * shortcut: X can change these at any time; read them again if X's bill is higher than the buttons said.
 */
const PRICE: Record<XKind, number> = { profile: 0.01, posts: 0.005, followers: 0.01, following: 0.01, search: 0.015 };

/** X gives at most 100 posts at once, and 1,000 people. */
export const countFor = (kind: XKind, count: number) =>
  kind === 'profile' ? 1 : kind === 'posts' || kind === 'search' ? Math.min(count, 100) : count;

/** The most one press can cost, as the buttons show it. */
export const costOf = (kind: XKind, count: number) => `$${(PRICE[kind] * countFor(kind, count)).toFixed(2)}`;

/** Two pages as one answer, each person or post once. */
export function mergePages(first: XResult, next: XResult): XResult {
  const join = <T extends { id: string }>(a: T[] = [], b?: T[]) => {
    const seen = new Set(a.map(x => x.id));
    return b && [...a, ...b.filter(x => !seen.has(x.id))];
  };
  return {
    people: join(first.people, next.people),
    posts: join(first.posts, next.posts),
    next_cursor: next.next_cursor,
  };
}

/** The people or posts on screen as a CSV. */
export function xCsv(r: XResult): string {
  const rows: unknown[][] = r.posts
    ? [
        ['date', 'username', 'name', 'text', 'views', 'likes', 'replies', 'reposts', 'link'],
        ...r.posts.map(p => [
          p.created_at,
          p.author?.username,
          p.author?.name,
          p.text,
          p.views,
          p.likes,
          p.replies,
          p.reposts,
          p.link,
        ]),
      ]
    : [
        ['username', 'name', 'bio', 'location', 'website', 'followers', 'following', 'posts', 'verified', 'link'],
        ...(r.people ?? []).map(u => [
          u.username,
          u.name,
          u.bio,
          u.location,
          u.website,
          u.followers,
          u.following,
          u.posts,
          u.verified,
          u.link,
        ]),
      ];
  return rows.map(row => row.map(escapeCsvCell).join(',')).join('\r\n');
}
