import { useEffect, useRef, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { InstagramKind, InstagramMedia, InstagramResult, InstagramUser } from '../../types/instagram';
import {
  ABOUT_AN_ACCOUNT,
  askError,
  commentersOf,
  commentsUnderPosts,
  INSTAGRAM_KINDS,
  instagramCsv,
  kindFor,
  mediaOf,
  mergePages,
  POST_COMMENTS,
  webLink,
} from './instagram';
import { Followers, FollowersFile, FollowLink } from './InstagramFollowers';

/** "Load many" stops here: each page is a round of requests to Instagram. */
const MANY = 500;
/** An answer takes a few seconds; the first one on a PC also installs the service. */
const SLOW_MS = 10_000;

/** What is on screen, with the question it answers: the form can change under it. */
interface Shown {
  kind: InstagramKind;
  /** What had results: the next page belongs to this text. */
  text: string;
  result: InstagramResult;
}

const count = (n?: number | null) => (n === null || n === undefined ? '?' : n.toLocaleString());
const day = (d?: string | null) => (d ? new Date(d).toLocaleDateString() : '');
const sizeOf = (kind: InstagramKind, r: InstagramResult) => (r.comments ?? mediaOf(kind, r)).length;

/** Public Instagram data without connecting an account: profiles, posts, reels, comments, searches. */
export function InstagramTab() {
  const [kind, setKind] = useState<InstagramKind>('profile');
  const [text, setText] = useState('');
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  /** findAccounts: what to search instead of an account that does not exist. */
  const [error, setError] = useState<{ message: string; findAccounts?: string } | null>(null);
  /** Raised by every new question, by Stop and on leaving, so an older answer is dropped. */
  const turn = useRef(0);
  useEffect(() => () => void turn.current++, []);
  useEffect(hideReferrer, []);
  const field = INSTAGRAM_KINDS.find(k => k.id === kind) ?? INSTAGRAM_KINDS[0];

  const work = async (job: (current: () => boolean) => Promise<void>, findAccounts?: string) => {
    const mine = ++turn.current;
    const current = () => turn.current === mine;
    setBusy(true);
    setSlow(false);
    setError(null);
    const timer = setTimeout(() => current() && setSlow(true), SLOW_MS);
    try {
      await job(current);
    } catch (err) {
      if (!current()) return;
      const status = (err as { status?: number }).status;
      const message = askError(err);
      setError({ message, findAccounts: status === 404 || status === 400 ? findAccounts : undefined });
    } finally {
      clearTimeout(timer);
      if (current()) setBusy(false);
    }
  };

  const readCommenters = async (current: () => boolean, account: string, from?: InstagramResult) => {
    // Stop ends it at the next question, not after the post it is on.
    const ask: typeof scrapingApi.instagram = (...question) => {
      if (!current()) throw new Error('Stopped');
      return scrapingApi.instagram(...question);
    };
    for await (const result of commentsUnderPosts(ask, account, from)) {
      if (!current()) return;
      setShown({ kind: 'commenters', text: account, result });
    }
  };

  /** Ask, from the form or from a result, e.g. a trending keyword or an account. */
  const open: Open = (chosen, nextText, matches) => {
    const nextKind = kindFor(chosen, nextText);
    if (nextKind === 'followers') {
      // Nothing to ask: the form now shows how to get the file.
      stop();
      setKind(nextKind);
      setShown(null);
      setError(null);
      return;
    }
    // A highlight, or another match for the name typed, is not something to show in the form.
    if (nextKind !== 'stories' && !matches) {
      setKind(nextKind);
      setText(nextText);
    }
    const isName = ABOUT_AN_ACCOUNT.includes(nextKind) && !nextText.includes('/');
    void work(
      async current => {
        setShown(null);
        if (nextKind === 'commenters') return readCommenters(current, nextText);
        const answer = await scrapingApi.instagram(nextKind, nextText);
        const result = matches ? { ...answer, matches } : answer;
        if (current()) setShown({ kind: nextKind, text: result.searched_for ?? nextText, result });
      },
      isName ? nextText.replace('@', '').trim() : undefined,
    );
  };

  const more = (upTo: number) =>
    work(async current => {
      let now = shown;
      if (now?.kind === 'commenters') return readCommenters(current, now.text, now.result);
      while (now?.result.next_cursor) {
        const page = await scrapingApi.instagram(now.kind, now.text, now.result.next_cursor);
        if (!current()) return;
        now = { ...now, result: mergePages(now.result, page) };
        setShown(now);
        if (sizeOf(now.kind, now.result) >= upTo) return;
      }
    });

  const stop = () => {
    turn.current++;
    setBusy(false);
  };

  const download = (format: 'csv' | 'json') => {
    if (!shown) return;
    // The byte-order mark is what makes Excel read a CSV as UTF-8.
    const body =
      format === 'csv' ? `\uFEFF${instagramCsv(shown.kind, shown.result)}` : JSON.stringify(shown.result, null, 2);
    const url = URL.createObjectURL(new Blob([body], { type: format === 'csv' ? 'text/csv' : 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `instagram-${shown.kind}-${shown.text.replace(/[^\w.-]+/g, '_').slice(0, 60)}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        See any public Instagram account, its posts and reels, comments, searches and trends. No Instagram account is
        connected or needed. Private accounts cannot be read.
      </p>
      <form
        className="sa-form"
        onSubmit={e => {
          e.preventDefault();
          open(kind, text);
        }}
      >
        <div className="sa-form sa-inline">
          <label>
            What to get
            <select className="input" value={kind} onChange={e => setKind(e.target.value as InstagramKind)}>
              {INSTAGRAM_KINDS.map(k => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          {field.input && (
            <label className="sa-grow">
              {field.input}
              <input
                className="input"
                required
                maxLength={500}
                placeholder={field.example}
                value={text}
                onChange={e => setText(e.target.value)}
              />
            </label>
          )}
          {kind !== 'followers' && (
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Search size={14} aria-hidden /> {busy ? 'Reading…' : 'Get'}
            </button>
          )}
        </div>
      </form>
      {kind === 'followers' && (
        <FollowersFile
          onRead={followers => {
            stop();
            setError(null);
            setShown({ kind: 'followers', text: 'my-account', result: { followers } });
          }}
          onError={message => {
            stop();
            setShown(null);
            setError({ message });
          }}
        />
      )}
      {error && (
        <p className="sa-error" role="alert">
          {error.message}{' '}
          {error.findAccounts && (
            <button type="button" className="sa-chip" onClick={() => open('accounts', error.findAccounts ?? '')}>
              Find accounts about “{error.findAccounts}”
            </button>
          )}
        </p>
      )}
      {busy && slow && !shown && (
        <p className="sa-help" role="status">
          Still working. The first time on a PC the Instagram service is set up, which can take a minute.
        </p>
      )}
      {shown && (
        <>
          <Answer shown={shown} open={open} />
          <div className="sa-actions">
            {(shown.result.next_cursor || shown.result.unfinished) && !busy && (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => void more(0)}>
                  Load more
                </button>
                {shown.kind !== 'commenters' && (
                  <button type="button" className="btn btn-secondary" onClick={() => void more(MANY)}>
                    Load up to {MANY}
                  </button>
                )}
              </>
            )}
            {busy && (
              <button type="button" className="btn btn-secondary" onClick={stop}>
                Stop
              </button>
            )}
            {shown.kind !== 'trending' && shown.kind !== 'highlights' && (
              <button type="button" className="btn btn-secondary" onClick={() => download('csv')}>
                <Download size={14} aria-hidden /> CSV
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => download('json')}>
              <Download size={14} aria-hidden /> JSON
            </button>
          </div>
        </>
      )}
    </section>
  );
}

export type Open = (kind: InstagramKind, text: string, matches?: InstagramResult['matches']) => void;

function Answer({ shown, open }: { shown: Shown; open: Open }) {
  const { kind, result } = shown;
  if (kind === 'profile') return <Profile result={result} open={open} />;
  if (result.followers) return <Followers followers={result.followers} open={open} />;
  if (kind === 'commenters') return <Commenters result={result} open={open} />;
  if (result.sections)
    return result.sections.map(s => (
      <div key={s.section}>
        <h3>{s.title}</h3>
        <div className="sa-card-head">
          {s.entries.map(e => {
            const name = e.keyword ?? e.user?.username;
            if (!name) return null;
            return (
              <button
                key={e.rank}
                type="button"
                className="sa-chip"
                onClick={() => open(e.keyword ? 'search' : 'profile', name)}
              >
                {name}
              </button>
            );
          })}
        </div>
      </div>
    ));
  if (result.similar_users)
    return result.similar_users.length ? (
      <>
        {result.searched_for && (
          <p className="sa-help">
            {kind === 'similar' && 'Instagram suggests no accounts for this one. '}
            These accounts have popular reels about “{result.searched_for}”.
          </p>
        )}
        <Accounts users={result.similar_users} open={open} />
      </>
    ) : (
      <p className="sa-muted">No accounts found. {OTHER_WORDS}</p>
    );
  if (result.highlights)
    return result.highlights.length ? (
      <div className="sa-card-head">
        {result.highlights.map(h => (
          <button key={h.id} type="button" className="sa-chip" onClick={() => open('stories', h.id)}>
            {h.title || 'Untitled'}
          </button>
        ))}
      </div>
    ) : (
      <p className="sa-muted">This account has no highlights.</p>
    );
  if (result.comments && !result.comments.length)
    return <p className="sa-muted">No comments here, or the owner turned them off.</p>;
  if (result.comments)
    return (
      <>
        <p className="sa-help" role="status">
          {result.comments.length} comments. Instagram shows replies only to logged-in users, so its own number can be
          higher.
        </p>
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>User</th>
                <th>Comment</th>
                <th>Likes</th>
              </tr>
            </thead>
            <tbody>
              {result.comments.map(c => (
                <tr key={c.id}>
                  <td>{day(c.created_at)}</td>
                  <td>
                    {c.user?.username} <FollowLink username={c.user?.username} />
                  </td>
                  <td className="sc-comment">{c.text}</td>
                  <td>{count(c.like_count)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );

  const media = mediaOf(kind, result);
  return (
    <>
      {kind === 'search' && media.length > 0 && result.searched_for !== result.query && (
        <p className="sa-help">
          Instagram has nothing for “{result.query}”. Showing “{result.searched_for}”.
        </p>
      )}
      {result.matches && (
        <div className="sa-card-head">
          <span className="sa-help">Which one?</span>
          {result.matches.slice(0, 8).map(m => (
            <button
              key={m.id}
              type="button"
              className={m.id === shown.text ? 'sa-chip whatsapp' : 'sa-chip'}
              aria-pressed={m.id === shown.text}
              onClick={() => open(kind, m.id, result.matches)}
            >
              {m.title}
            </button>
          ))}
        </div>
      )}
      <p className="sa-help" role="status">
        {media.length ? `${media.length} loaded.` : nothing(kind, result)}
      </p>
      <ul className="sc-ig-grid">
        {media.map(m => (
          <MediaCard key={m.id} media={m} open={open} />
        ))}
      </ul>
    </>
  );
}

const OTHER_WORDS =
  'Try other words in English letters, best two or three together: “yoga at home” has results where “yoga” has none.';

function nothing(kind: InstagramKind, result: InstagramResult): string {
  if (result.is_private) return 'This account is private: its posts cannot be read.';
  if (kind === 'search') return `Nothing found. ${OTHER_WORDS}`;
  if (result.next_cursor) return 'Nothing on this page. Press Load more.';
  if (kind === 'reels') return 'This account has no reels. Its photos are under All posts.';
  return kind === 'posts' ? 'This account has no posts.' : 'Nothing found.';
}

function Profile({ result, open }: { result: InstagramResult; open: Open }) {
  const name = result.username ?? '';
  return (
    <div className="sa-form">
      <div className="sc-ig-profile">
        {result.profile_picture && <Picture src={result.profile_picture} alt="" />}
        <div>
          <strong>{result.full_name || name}</strong> @{name}
          {result.is_verified && ' ✓'}
          <p className="sa-help">
            {count(result.follower_count)} followers · {count(result.following_count)} following ·{' '}
            {count(result.post_count)} posts{result.category && ` · ${result.category}`}
          </p>
          {result.biography && <p className="sc-ig-bio">{result.biography}</p>}
          {result.bio_links?.map(l => (
            <a key={l.link} href={webLink(l.link)} target="_blank" rel="noopener noreferrer" className="sa-chip">
              {l.title || l.link.replace(/^https?:\/\/(www\.)?/, '')}
            </a>
          ))}
          <p className="sa-help">
            <FollowLink username={name} className="btn btn-primary" /> Opens Instagram. Press Follow there, from your
            own account.
          </p>
        </div>
      </div>
      {result.is_private ? (
        <p className="sa-muted">This account is private: its posts cannot be read.</p>
      ) : (
        <div className="sa-actions">
          {(['posts', 'reels', 'commenters', 'followers', 'highlights', 'similar'] as const).map(k => (
            <button key={k} type="button" className="btn btn-secondary" onClick={() => open(k, name)}>
              {INSTAGRAM_KINDS.find(x => x.id === k)?.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Commenters({ result, open }: { result: InstagramResult; open: Open }) {
  const people = commentersOf(result);
  const posts = result.posts?.length ?? 0;
  if (!posts && !result.unfinished) return <p className="sa-muted">{nothing('posts', result)}</p>;
  return (
    <>
      <p className="sa-help" role="status">
        People who commented: {people.length}. Posts read: {posts}
        {result.unfinished ? ', and there are more.' : ', all that Instagram shows.'}
        {!!result.skipped?.length && ` Posts that could not be read: ${result.skipped.length}.`} Counted from about the
        newest {POST_COMMENTS} comments of each post, without replies.
      </p>
      {people.length > 0 && (
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>User</th>
                <th>Comments</th>
                <th>Posts</th>
                <th>Latest</th>
                <th>Latest comment</th>
              </tr>
            </thead>
            <tbody>
              {people.map(p => (
                <tr key={p.user.username}>
                  <td>
                    <button type="button" className="sa-chip" onClick={() => open('profile', p.user.username ?? '')}>
                      @{p.user.username}
                    </button>
                    <FollowLink username={p.user.username} />
                  </td>
                  <td>{p.comments}</td>
                  <td>{p.posts.size}</td>
                  <td>{day(p.latest.created_at)}</td>
                  <td className="sc-comment">{p.latest.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Accounts({ users, open }: { users: InstagramUser[]; open: Open }) {
  return (
    <ul className="sc-ig-grid">
      {users.map(u => (
        <li key={u.id ?? u.username} className="sc-ig-card">
          <div className="sc-ig-profile">
            {u.profile_picture && <Picture src={u.profile_picture} alt="" />}
            <div>
              <strong>{u.full_name || u.username}</strong>
              <br />
              <button type="button" className="sa-chip" onClick={() => open('profile', u.username ?? '')}>
                @{u.username}
              </button>
              <FollowLink username={u.username} />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function MediaCard({ media: m, open }: { media: InstagramMedia; open: Open }) {
  const s = m.stats;
  const link = webLink(m.link);
  return (
    <li className="sc-ig-card">
      <div className="sc-ig-media">
        {m.video?.link ? (
          <video src={m.video.link} poster={m.image ?? undefined} controls preload="none" aria-label="Video" />
        ) : m.image ? (
          <Picture src={m.image} alt={(m.caption ?? '').slice(0, 100)} />
        ) : (
          <span className="sa-muted">No preview</span>
        )}
      </div>
      <p className="sa-help">
        {m.owner?.username && (
          <button type="button" className="sa-chip" onClick={() => open('profile', m.owner?.username ?? '')}>
            @{m.owner.username}
          </button>
        )}{' '}
        {day(m.published_at)}
      </p>
      {s && (
        <p className="sa-help">
          {s.play_count !== null && `▶ ${count(s.play_count)} · `}❤ {count(s.like_count)} · 💬 {count(s.comment_count)}
        </p>
      )}
      {m.audio?.title && <p className="sa-help">♪ {[m.audio.title, m.audio.artist].filter(Boolean).join(' · ')}</p>}
      {m.caption && <p className="sc-ig-caption">{m.caption}</p>}
      {link && (
        <div className="sa-actions">
          <a href={link} target="_blank" rel="noopener noreferrer" className="sa-chip">
            Open
          </a>
          {m.code && (
            <button type="button" className="sa-chip" onClick={() => open('comments', link)}>
              Comments
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * Instagram's servers refuse a video when the request names another site, and <video> has no referrerPolicy of its
 * own, so the whole page stops naming itself while this tab is open. Leaving puts back what main.ts sends.
 */
function hideReferrer() {
  const meta = document.createElement('meta');
  meta.name = 'referrer';
  meta.content = 'no-referrer';
  document.head.append(meta);
  return () => {
    meta.content = 'strict-origin-when-cross-origin';
    meta.remove();
  };
}

/** Instagram's picture links expire after some days; a dead one leaves a gap instead of a broken image. */
export function Picture({ src, alt }: { src: string; alt: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <span className="sa-muted">No preview</span>;
  return <img src={src} alt={alt} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />;
}
