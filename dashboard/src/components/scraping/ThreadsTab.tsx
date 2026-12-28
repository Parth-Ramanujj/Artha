import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Download, Search } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { ThreadsAccount, ThreadsPost, ThreadsProfile } from '../../types/meta';
import { saveBlob } from './form';
import { askError, webLink } from './instagram';
import { Picture } from './InstagramTab';
import { day, number, rowsCsv } from './meta';

interface Posts {
  kind: 'posts' | 'search';
  /** What was asked: the next page belongs to it. */
  q: string;
  rows: ThreadsPost[];
  next: string | null;
  fromWeb: boolean;
}

/** Public Threads data from Meta's own API, through the person's own Threads login. It needs Meta's approval (App Review). */
export function ThreadsTab() {
  // A sign-in that failed comes back with its reason in the address.
  const [params, setParams] = useSearchParams();
  const [failed] = useState(() => params.get('threads') ?? '');
  /** null: not connected. undefined: not known yet, or the login has a problem (see the error). */
  const [account, setAccount] = useState<ThreadsAccount | null>();
  const [kind, setKind] = useState<'search' | 'profile'>('search');
  const [text, setText] = useState('');
  const [profile, setProfile] = useState<ThreadsProfile | null>(null);
  const [posts, setPosts] = useState<Posts | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(failed);

  useEffect(() => {
    let live = true;
    scrapingApi
      .threadsAccount()
      .then(
        found => live && setAccount(found.account),
        (err: unknown) => live && setError(askError(err)),
      )
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (params.has('threads')) setParams({}, { replace: true });
  }, [params, setParams]);

  const work = async (job: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await job();
    } catch (err) {
      setError(askError(err));
    } finally {
      setBusy(false);
    }
  };

  const connect = () =>
    work(async () => {
      window.location.assign((await scrapingApi.threadsConnect()).url);
    });
  const disconnect = () =>
    work(async () => {
      await scrapingApi.threadsDisconnect();
      setAccount(null);
      setProfile(null);
      setPosts(null);
    });

  const getPosts = (what: Posts['kind'], q: string, from?: Posts) =>
    work(async () => {
      if (what === 'search') setProfile(null);
      if (!from) setPosts(null);
      const found = await scrapingApi.threads(what, q, from?.next ?? '');
      const rows = [...(from?.rows ?? []), ...(found.posts ?? [])];
      setPosts({ kind: what, q, rows, next: found.next_cursor ?? null, fromWeb: found.from_web ?? false });
    });
  const getProfile = (q: string) =>
    work(async () => {
      setKind('profile');
      setText(q);
      setProfile(null);
      setPosts(null);
      setProfile((await scrapingApi.threads('profile', q)).profile ?? null);
    });

  const download = (from: Posts) => {
    const name = from.q.replace(/[^\w.-]+/g, '_').slice(0, 60);
    // The byte-order mark is what makes Excel read a CSV as UTF-8.
    saveBlob(new Blob([`\uFEFF${rowsCsv(from.rows)}`], { type: 'text/csv' }), `threads-${from.kind}-${name}.csv`);
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        Search public Threads posts by a word, or see a public profile and its posts. The data comes from Meta&apos;s
        own API through your own Threads login, and is not saved. Until Meta approves the app, posts of other people
        come from a web search, and only @meta, @threads, @instagram and @facebook can be opened as a profile. Threads
        does not give lists of followers. Only the super admin sees this tab.
      </p>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {account ? (
        <div className="sa-actions">
          <span>
            Connected as <strong>@{account.username}</strong>
          </span>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </button>
        </div>
      ) : (
        <div className="sa-actions">
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void connect()}>
            Connect Threads
          </button>
        </div>
      )}
      {account && (
        <form
          className="sa-form"
          onSubmit={e => {
            e.preventDefault();
            void (kind === 'profile' ? getProfile(text) : getPosts('search', text));
          }}
        >
          <div className="sa-form sa-inline">
            <label>
              What to get
              <select className="input" value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
                <option value="search">Posts with a word</option>
                <option value="profile">A profile</option>
              </select>
            </label>
            <label className="sa-grow">
              {kind === 'profile' ? '@name or link' : 'Word or words'}
              <input
                className="input"
                required
                maxLength={500}
                placeholder={kind === 'profile' ? '@meta' : 'health insurance'}
                value={text}
                onChange={e => setText(e.target.value)}
              />
            </label>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Search size={14} aria-hidden /> {busy ? 'Reading…' : 'Get'}
            </button>
          </div>
        </form>
      )}
      {profile && (
        <>
          <Profile profile={profile} />
          <div className="sa-actions">
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => void getPosts('posts', profile.username)}
            >
              Posts
            </button>
          </div>
        </>
      )}
      {posts && (
        <>
          <PostTable posts={posts} busy={busy} onProfile={name => void getProfile(name)} />
          <div className="sa-actions">
            {posts.next && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void getPosts(posts.kind, posts.q, posts)}
              >
                {busy ? 'Reading…' : 'Load more'}
              </button>
            )}
            {posts.rows.length > 0 && (
              <button type="button" className="btn btn-secondary" onClick={() => download(posts)}>
                <Download size={14} aria-hidden /> CSV
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/** Threads' own page, where the person confirms from their own login. */
function Follow({ username, className = 'sa-chip' }: { username: string; className?: string }) {
  return (
    <a
      href={`https://www.threads.com/intent/follow?username=${encodeURIComponent(username)}`}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      aria-label={`Follow @${username} on Threads`}
      title="Opens Threads, which asks you to confirm"
    >
      Follow ↗
    </a>
  );
}

function Profile({ profile: p }: { profile: ThreadsProfile }) {
  return (
    <div className="sc-ig-profile">
      {webLink(p.picture) && <Picture src={p.picture ?? ''} alt="" />}
      <div>
        <strong>{p.name ?? p.username}</strong> @{p.username} {p.verified && '✔'}
        <p className="sa-help">
          {number(p.followers)} followers · in the last 7 days: {number(p.week.views)} views, {number(p.week.likes)}{' '}
          likes, {number(p.week.replies)} replies, {number(p.week.reposts)} reposts
        </p>
        {p.bio && <p className="sc-ig-bio">{p.bio}</p>}
        <p className="sa-help">
          <Follow username={p.username} className="btn btn-primary" />{' '}
          <a href={webLink(p.link)} target="_blank" rel="noopener noreferrer">
            Open on Threads
          </a>
        </p>
      </div>
    </div>
  );
}

function PostTable({ posts, busy, onProfile }: { posts: Posts; busy: boolean; onProfile: (name: string) => void }) {
  if (!posts.rows.length) return <p className="sa-muted">Threads shows no posts here.</p>;
  return (
    <>
      <p className="sa-help" role="status">
        {posts.rows.length.toLocaleString()} posts.
        {posts.fromWeb && ' Found by a web search: the newest posts can be missing.'}
      </p>
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>Date</th>
              {posts.kind === 'search' && <th>Person</th>}
              <th>Post</th>
              <th>On Threads</th>
            </tr>
          </thead>
          <tbody>
            {posts.rows.map(p => (
              <tr key={p.id}>
                <td>{day(p.created_at)}</td>
                {posts.kind === 'search' && (
                  <td>
                    {posts.fromWeb ? (
                      // Meta does not open other people's profiles here before it approves the app.
                      <a href={`https://www.threads.com/@${p.username}`} target="_blank" rel="noopener noreferrer">
                        @{p.username}
                      </a>
                    ) : (
                      <button
                        type="button"
                        className="sa-chip"
                        disabled={busy}
                        title="See this profile"
                        onClick={() => onProfile(p.username)}
                      >
                        @{p.username}
                      </button>
                    )}{' '}
                    <Follow username={p.username} />
                  </td>
                )}
                <td className="sc-comment">{p.text ?? <span className="sa-muted">No text</span>}</td>
                <td>
                  {webLink(p.link) && (
                    <a href={webLink(p.link)} target="_blank" rel="noopener noreferrer">
                      Open
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
