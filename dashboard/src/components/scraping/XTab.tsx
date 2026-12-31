import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Search } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { XAccount, XKind, XPost, XResult, XUser } from '../../types/x';
import { saveBlob } from './form';
import { askError, webLink } from './instagram';
import { Picture } from './InstagramTab';
import { costOf, countFor, mergePages, xCsv } from './x';

const COUNTS = [10, 50, 100, 1000];
const LISTS = [
  { id: 'posts', label: 'Posts' },
  { id: 'followers', label: 'Followers' },
  { id: 'following', label: 'Following' },
] as const;

interface List {
  kind: Exclude<XKind, 'profile'>;
  /** What was asked, from which account: the next page belongs to these. */
  q: string;
  account: string;
  result: XResult;
}

const number = (n: number | null) => (n === null ? '?' : n.toLocaleString());
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString() : '');

/**
 * Public X (Twitter) data from X's own API. X charges the connected account for every record, so nothing is asked
 * without a press, and each button says the most that press can cost.
 */
export function XTab() {
  /** null until the list is here. */
  const [accounts, setAccounts] = useState<XAccount[] | null>(null);
  const [account, setAccount] = useState('');
  const [kind, setKind] = useState<'profile' | 'search'>('profile');
  const [text, setText] = useState('');
  const [count, setCount] = useState(10);
  const [profile, setProfile] = useState<XUser | null>(null);
  const [list, setList] = useState<List | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    scrapingApi.xAccounts().then(
      found => {
        if (left.current) return;
        setAccounts(found);
        setAccount(found[0]?.id ?? '');
      },
      (err: unknown) => {
        if (!left.current) setError(askError(err));
      },
    );
    return () => void (left.current = true);
  }, []);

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

  const getList = (listKind: List['kind'], q: string) =>
    work(async () => {
      setList(null);
      const result = await scrapingApi.x(listKind, account, q, countFor(listKind, count));
      setList({ kind: listKind, q, account, result });
    });

  const get = () => {
    setProfile(null);
    if (kind === 'search') return getList('search', text);
    return work(async () => {
      setList(null);
      setProfile((await scrapingApi.x('profile', account, text)).profile ?? null);
    });
  };

  const more = (from: List) =>
    work(async () => {
      const page = await scrapingApi.x(
        from.kind,
        from.account,
        from.q,
        countFor(from.kind, count),
        from.result.next_cursor ?? '',
      );
      setList({ ...from, result: mergePages(from.result, page) });
    });

  const download = (from: List) => {
    const name = (from.kind === 'search' ? from.q : (profile?.username ?? from.q)).replace(/[^\w.-]+/g, '_');
    // The byte-order mark is what makes Excel read a CSV as UTF-8.
    saveBlob(new Blob([`\uFEFF${xCsv(from.result)}`], { type: 'text/csv' }), `x-${from.kind}-${name.slice(0, 60)}.csv`);
  };

  const help = (
    <p className="sa-help">
      See any public X (Twitter) account, its posts, its followers and who it follows, or search the posts of the last 7
      days. X charges your own connected X account for every record. The most a press can cost is written on its button.
      Nothing is saved. Only the super admin sees this tab.
    </p>
  );
  const failed = error && (
    <p className="sa-error" role="alert">
      {error}
    </p>
  );
  if (!accounts?.length)
    return (
      <section className="sa-panel">
        {help}
        {failed}
        {accounts && (
          <p>
            No X account is connected yet. <Link to="/social-automation">Connect one in Social Automation</Link>, and
            add credit to it at{' '}
            <a href="https://console.x.com" target="_blank" rel="noopener noreferrer">
              console.x.com
            </a>
            . You can also set a spending limit there.
          </p>
        )}
      </section>
    );

  return (
    <section className="sa-panel">
      {help}
      <form
        className="sa-form"
        onSubmit={e => {
          e.preventDefault();
          void get();
        }}
      >
        <div className="sa-form sa-inline">
          <label>
            What to get
            <select className="input" value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
              <option value="profile">An account</option>
              <option value="search">Posts or replies</option>
            </select>
          </label>
          <label className="sa-grow">
            {kind === 'profile' ? '@name or link' : "Words, or a post's link for its replies"}
            <input
              className="input"
              required
              maxLength={480}
              placeholder={kind === 'profile' ? '@X' : 'health insurance'}
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </label>
          <label>
            At most, each time
            <select className="input" value={count} onChange={e => setCount(Number(e.target.value))}>
              {COUNTS.map(n => (
                <option key={n} value={n}>
                  {n === 1000 ? '1,000 people or 100 posts' : n}
                </option>
              ))}
            </select>
          </label>
          <label>
            Paid by
            <select className="input" value={account} onChange={e => setAccount(e.target.value)}>
              {accounts.map(a => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Search size={14} aria-hidden /> {busy ? 'Reading…' : `Get · up to ${costOf(kind, count)}`}
          </button>
        </div>
      </form>
      {failed}
      {profile && (
        <>
          <Profile user={profile} />
          {profile.is_private ? (
            <p className="sa-muted">This account is private: X shows its posts and people only to its followers.</p>
          ) : (
            <div className="sa-actions">
              {LISTS.map(l => (
                <button
                  key={l.id}
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy}
                  onClick={() => void getList(l.id, profile.id)}
                >
                  {l.label} · up to {costOf(l.id, count)}
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {list && (
        <>
          {list.result.posts ? <Posts posts={list.result.posts} /> : <People people={list.result.people ?? []} />}
          <div className="sa-actions">
            {list.result.next_cursor && (
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void more(list)}>
                {busy ? 'Reading…' : `More · up to ${costOf(list.kind, count)}`}
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => download(list)}>
              <Download size={14} aria-hidden /> CSV
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** X's own page asks to confirm, from the account the person is logged in with there. X forbids following in bulk. */
function Follow({ username, className = 'sa-chip' }: { username: string; className?: string }) {
  return (
    <a
      href={`https://x.com/intent/follow?screen_name=${encodeURIComponent(username)}`}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
      aria-label={`Follow @${username} on X`}
      title="Opens X, which asks you to confirm"
    >
      Follow ↗
    </a>
  );
}

function Profile({ user: u }: { user: XUser }) {
  const website = webLink(u.website);
  return (
    <div className="sc-ig-profile">
      {webLink(u.picture) && <Picture src={u.picture ?? ''} alt="" />}
      <div>
        <strong>{u.name}</strong> @{u.username} {u.verified && '✔'}
        <p className="sa-help">
          {number(u.followers)} followers · {number(u.following)} following · {number(u.posts)} posts
          {u.location && ` · ${u.location}`}
          {u.created_at && ` · since ${day(u.created_at)}`}
        </p>
        {u.bio && <p className="sc-ig-bio">{u.bio}</p>}
        {website && (
          <p>
            <a href={website} target="_blank" rel="noopener noreferrer">
              {website}
            </a>
          </p>
        )}
        <p className="sa-help">
          <Follow username={u.username} className="btn btn-primary" />{' '}
          <a href={u.link} target="_blank" rel="noopener noreferrer">
            Open on X
          </a>
        </p>
      </div>
    </div>
  );
}

function People({ people }: { people: XUser[] }) {
  if (!people.length) return <p className="sa-muted">X shows nobody here.</p>;
  return (
    <>
      <p className="sa-help" role="status">
        {people.length.toLocaleString()} people.
      </p>
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>Person</th>
              <th>About</th>
              <th>Location</th>
              <th>Followers</th>
            </tr>
          </thead>
          <tbody>
            {people.map(u => (
              <tr key={u.id}>
                <td>
                  <a href={u.link} target="_blank" rel="noopener noreferrer">
                    {u.name}
                  </a>{' '}
                  @{u.username} <Follow username={u.username} />
                </td>
                <td className="sc-comment">{u.bio}</td>
                <td>{u.location}</td>
                <td>{number(u.followers)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Posts({ posts }: { posts: XPost[] }) {
  if (!posts.length) return <p className="sa-muted">No posts found. A search sees only the last 7 days.</p>;
  const byMany = posts.some(p => p.author);
  return (
    <>
      <p className="sa-help" role="status">
        {posts.length.toLocaleString()} posts, newest first.
      </p>
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>Date</th>
              {byMany && <th>Person</th>}
              <th>Post</th>
              <th>Views</th>
              <th>Likes</th>
              <th>Replies</th>
              <th>On X</th>
            </tr>
          </thead>
          <tbody>
            {posts.map(p => (
              <tr key={p.id}>
                <td>{day(p.created_at)}</td>
                {byMany && (
                  <td>
                    {p.author && (
                      <>
                        {p.author.name} @{p.author.username} <Follow username={p.author.username} />
                      </>
                    )}
                  </td>
                )}
                <td className="sc-comment">{p.text}</td>
                <td>{number(p.views)}</td>
                <td>{number(p.likes)}</td>
                <td>{number(p.replies)}</td>
                <td>
                  <a href={p.link} target="_blank" rel="noopener noreferrer">
                    Open
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
