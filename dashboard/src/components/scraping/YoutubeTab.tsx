import { useEffect, useRef, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { YoutubeAccount, YoutubeChannel, YoutubeKind, YoutubeResult, YoutubeVideo } from '../../types/youtube';
import { saveBlob } from './form';
import { askError } from './instagram';
import { Picture } from './InstagramTab';
import { commentersOf, duration, mergePages, wordsOf, YOUTUBE_KINDS, youtubeCsv } from './youtube';

/** "Load many" stops here: 10 questions of 100 comments, or 20 of 50 videos. */
const MANY = 1000;

interface Shown {
  kind: YoutubeKind;
  /** What was asked: the next page belongs to this text. */
  text: string;
  result: YoutubeResult;
}
type Open = (kind: YoutubeKind, text: string) => void;

const count = (n: number | null) => (n === null ? '?' : n.toLocaleString());
const subscribers = (n: number | null) => (n === null ? 'Subscribers hidden' : `${count(n)} subscribers`);
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString() : '');
const sizeOf = (r: YoutubeResult) => (r.comments ?? r.videos ?? r.channels ?? []).length;
const ask = (kind: YoutubeKind, text: string, cursor?: string) =>
  scrapingApi.youtube(kind === 'commenters' ? 'comments' : kind, text, cursor);

/** Public YouTube data from Google's own API: channels, videos, comments and who wrote them, and Subscribe. */
export function YoutubeTab() {
  const [kind, setKind] = useState<YoutubeKind>('channel');
  const [text, setText] = useState('');
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  /** find: what to search instead of a channel that does not exist. */
  const [error, setError] = useState<{ message: string; find?: string } | null>(null);
  const [accounts, setAccounts] = useState<YoutubeAccount[]>([]);
  const [account, setAccount] = useState('');
  /** Raised by every new question, by Stop and on leaving, so an older answer is dropped. */
  const turn = useRef(0);
  useEffect(() => () => void turn.current++, []);
  useEffect(() => {
    let live = true;
    scrapingApi.youtubeAccounts().then(
      list => {
        if (!live) return;
        setAccounts(list);
        setAccount(list[0]?.id ?? '');
      },
      // Without the list, Subscribe opens YouTube instead.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  const field = YOUTUBE_KINDS.find(k => k.id === kind) ?? YOUTUBE_KINDS[0];

  const work = async (job: (current: () => boolean) => Promise<void>, find?: string) => {
    const mine = ++turn.current;
    const current = () => turn.current === mine;
    setBusy(true);
    setError(null);
    try {
      await job(current);
    } catch (err) {
      if (!current()) return;
      const status = (err as { status?: number }).status;
      setError({ message: askError(err), find: status === 404 || status === 400 ? find : undefined });
    } finally {
      if (current()) setBusy(false);
    }
  };

  /** Ask, from the form or from a result. */
  const open: Open = (nextKind, nextText) => {
    setKind(nextKind);
    setText(nextText);
    const isName = nextKind !== 'channels' && !nextText.includes('/');
    void work(
      async current => {
        setShown(null);
        const result = await ask(nextKind, nextText);
        if (current()) setShown({ kind: nextKind, text: nextText, result });
      },
      isName ? nextText.replace('@', '').trim() : undefined,
    );
  };

  const more = (upTo: number) =>
    work(async current => {
      let now = shown;
      while (now?.result.next_cursor) {
        const page = await ask(now.kind, now.text, now.result.next_cursor);
        if (!current()) return;
        now = { ...now, result: mergePages(now.result, page) };
        setShown(now);
        if (sizeOf(now.result) >= upTo) return;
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
      format === 'csv' ? `\uFEFF${youtubeCsv(shown.kind, shown.result)}` : JSON.stringify(shown.result, null, 2);
    const name = shown.text.replace(/[^\w.-]+/g, '_').slice(0, 60);
    saveBlob(
      new Blob([body], { type: format === 'csv' ? 'text/csv' : 'application/json' }),
      `youtube-${shown.kind}-${name}.${format}`,
    );
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        See any public YouTube channel, its videos and comments, and who wrote them. The data comes from YouTube&apos;s
        own API and is not saved. Using it means you agree to the{' '}
        <a href="https://www.youtube.com/t/terms" target="_blank" rel="noopener noreferrer">
          YouTube Terms of Service
        </a>{' '}
        and the{' '}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
          Google Privacy Policy
        </a>
        . See also Artha&apos;s{' '}
        <a href="/privacy-policy.html#youtube-google" target="_blank" rel="noopener noreferrer">
          Privacy Policy
        </a>
        .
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
            <select className="input" value={kind} onChange={e => setKind(e.target.value as YoutubeKind)}>
              {YOUTUBE_KINDS.map(k => (
                <option key={k.id} value={k.id}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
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
          {accounts.length > 0 && (
            <label>
              Subscribe from
              <select className="input" value={account} onChange={e => setAccount(e.target.value)}>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Search size={14} aria-hidden /> {busy ? 'Reading…' : 'Get'}
          </button>
        </div>
      </form>
      {error && (
        <p className="sa-error" role="alert">
          {error.message}{' '}
          {error.find && (
            <button type="button" className="sa-chip" onClick={() => open('channels', error.find ?? '')}>
              Find channels about “{error.find}”
            </button>
          )}
        </p>
      )}
      {shown && (
        <>
          <Answer shown={shown} open={open} account={account} />
          <div className="sa-actions">
            {shown.result.next_cursor && !busy && (
              <>
                <button type="button" className="btn btn-secondary" onClick={() => void more(0)}>
                  Load more
                </button>
                {/* Google allows only 100 channel searches a day. */}
                {shown.kind !== 'channels' && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => void more(sizeOf(shown.result) + MANY)}
                  >
                    Load {MANY.toLocaleString()} more
                  </button>
                )}
              </>
            )}
            {busy && (
              <button type="button" className="btn btn-secondary" onClick={stop}>
                Stop
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => download('csv')}>
              <Download size={14} aria-hidden /> CSV
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => download('json')}>
              <Download size={14} aria-hidden /> JSON
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function Answer({ shown, open, account }: { shown: Shown; open: Open; account: string }) {
  const { kind, result } = shown;
  if (kind === 'channel') return result.channel && <Channel channel={result.channel} open={open} account={account} />;
  if (result.channels)
    return result.channels.length ? (
      <ul className="sc-ig-grid">
        {result.channels.map(c => (
          <li key={c.id} className="sc-ig-card">
            <div className="sc-ig-profile">
              {c.picture && <Picture src={c.picture} alt="" />}
              <div>
                <strong>{c.title}</strong>
                <p className="sa-help">{subscribers(c.subscribers)}</p>
                <button type="button" className="sa-chip" onClick={() => open('channel', c.handle ?? c.id)}>
                  {c.handle ?? 'Open'}
                </button>
                <Subscribe id={c.id} name={c.title} account={account} />
              </div>
            </div>
          </li>
        ))}
      </ul>
    ) : (
      <p className="sa-muted">No channels found. Try other words.</p>
    );
  if (result.videos)
    return (
      <>
        <p className="sa-help" role="status">
          {result.videos.length ? `${result.videos.length} loaded.` : 'This channel has no public videos.'}
        </p>
        <ul className="sc-ig-grid">
          {result.videos.map(v => (
            <Video key={v.id} video={v} open={open} />
          ))}
        </ul>
      </>
    );

  const comments = result.comments ?? [];
  if (!comments.length) return <p className="sa-muted">No comments here, or the owner turned them off.</p>;
  const people = kind === 'commenters' ? commentersOf(result) : null;
  return (
    <>
      <p className="sa-help" role="status">
        {people
          ? `The people who wrote the newest ${comments.length} comments, each with their latest one.`
          : `${comments.length} comments, newest first. YouTube sends only some of the replies under a comment.`}
      </p>
      <div className="sa-table-wrap">
        <table className="sa-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Person</th>
              <th>{people ? 'Latest comment' : 'Comment'}</th>
              <th>Likes</th>
              <th>On YouTube</th>
            </tr>
          </thead>
          <tbody>
            {(people ?? comments).map(c => (
              <tr key={people && c.author ? c.author.id : c.id}>
                <td>{day(c.created_at)}</td>
                <td>
                  {c.author && (
                    <>
                      <button type="button" className="sa-chip" onClick={() => open('channel', c.author?.id ?? '')}>
                        {c.author.name}
                      </button>
                      <Subscribe id={c.author.id} name={c.author.name} account={account} />
                    </>
                  )}
                </td>
                <td className="sc-comment">
                  {c.reply && '↳ '}
                  {wordsOf(c)}
                </td>
                <td>{count(c.likes)}</td>
                <td>
                  <a href={c.link} target="_blank" rel="noopener noreferrer">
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

function Channel({ channel: c, open, account }: { channel: YoutubeChannel; open: Open; account: string }) {
  return (
    <div className="sa-form">
      <div className="sc-ig-profile">
        {c.picture && <Picture src={c.picture} alt="" />}
        <div>
          <strong>{c.title}</strong> {c.handle}
          <p className="sa-help">
            {subscribers(c.subscribers)} · {count(c.videos)} videos · {count(c.views)} views
            {c.country && ` · ${c.country}`}
            {c.created_at && ` · since ${day(c.created_at)}`}
          </p>
          {c.description && <p className="sc-ig-bio">{c.description}</p>}
          <p className="sa-help">
            <Subscribe id={c.id} name={c.title} account={account} className="btn btn-primary" />{' '}
            <a href={c.link} target="_blank" rel="noopener noreferrer">
              Open on YouTube
            </a>
          </p>
        </div>
      </div>
      <div className="sa-actions">
        {(['videos', 'comments', 'commenters'] as const).map(k => (
          <button key={k} type="button" className="btn btn-secondary" onClick={() => open(k, c.handle ?? c.id)}>
            {YOUTUBE_KINDS.find(x => x.id === k)?.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Video({ video: v, open }: { video: YoutubeVideo; open: Open }) {
  return (
    <li className="sc-ig-card">
      <a href={v.link} target="_blank" rel="noopener noreferrer" className="sc-ig-media sc-wide-media">
        {v.image ? <Picture src={v.image} alt="" /> : <span className="sa-muted">No preview</span>}
      </a>
      <p className="sc-ig-caption">
        <strong>{v.title}</strong>
      </p>
      <p className="sa-help">{[day(v.published_at), duration(v.duration)].filter(Boolean).join(' · ')}</p>
      <p className="sa-help">
        ▶ {count(v.views)} · 👍 {count(v.likes)} · 💬 {count(v.comments)}
      </p>
      <div className="sa-actions">
        <button type="button" className="sa-chip" onClick={() => open('comments', v.link)}>
          Comments
        </button>
        <button type="button" className="sa-chip" onClick={() => open('commenters', v.link)}>
          Commenters
        </button>
      </div>
    </li>
  );
}

interface SubscribeProps {
  id: string;
  name: string | null;
  /** The connection to subscribe from; without one, YouTube opens and asks there. */
  account: string;
  className?: string;
}

function Subscribe({ id, name, account, className = 'sa-chip' }: SubscribeProps) {
  /** The accounts this was done from, so that choosing another one offers it again. */
  const [done, setDone] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!account)
    return (
      <a
        href={`https://www.youtube.com/channel/${id}?sub_confirmation=1`}
        target="_blank"
        rel="noopener noreferrer"
        className={className}
        aria-label={`Subscribe to ${name ?? 'this channel'} on YouTube`}
        title="Opens YouTube, which asks you to confirm"
      >
        Subscribe ↗
      </a>
    );
  const subscribed = done.includes(account);
  const press = async () => {
    setBusy(true);
    setError('');
    try {
      await scrapingApi.youtubeSubscribe(account, id);
      setDone(list => [...list, account]);
    } catch (err) {
      setError(askError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={busy || subscribed}
        aria-label={`${subscribed ? 'Subscribed' : 'Subscribe'} to ${name ?? 'this channel'}`}
        onClick={() => void press()}
      >
        {subscribed ? 'Subscribed ✓' : busy ? 'Subscribing…' : 'Subscribe'}
      </button>
      {error && (
        <span className="sa-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
