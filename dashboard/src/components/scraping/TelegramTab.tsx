import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { TelegramChat, TelegramPost, TelegramResult } from '../../types/telegram';
import { askError, webLink } from './instagram';
import { Picture } from './InstagramTab';

interface Shown {
  /** What was asked: the next page belongs to these. */
  name: string;
  words: string;
  result: TelegramResult;
}

/**
 * A public Telegram channel or group, as Telegram's own web page shows it. Telegram's terms allow viewing and forbid
 * collecting, so there is no download and no "load many" here on purpose.
 */
export function TelegramTab() {
  const [name, setName] = useState('');
  const [words, setWords] = useState('');
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Raised by every new question and on leaving, so an older answer is dropped. */
  const turn = useRef(0);
  useEffect(() => () => void turn.current++, []);

  const ask = async (from?: Shown) => {
    const mine = ++turn.current;
    const asked = from ?? { name, words };
    setBusy(true);
    setError('');
    if (!from) setShown(null);
    try {
      const result = await scrapingApi.telegram(asked.name, asked.words, from?.result.next_before ?? '');
      if (turn.current !== mine) return;
      const posts = from?.result.posts ? [...from.result.posts, ...(result.posts ?? [])] : result.posts;
      setShown({ name: asked.name, words: asked.words, result: { ...result, posts } });
    } catch (err) {
      if (turn.current === mine) setError(askError(err));
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        See any public Telegram channel or group: its size, its description, and a channel&apos;s posts. No Telegram
        account is needed. Telegram allows its posts to be viewed but not collected, so nothing is saved and there is no
        download. Private channels and lists of members cannot be read.
      </p>
      <form
        className="sa-form"
        onSubmit={e => {
          e.preventDefault();
          void ask();
        }}
      >
        <div className="sa-form sa-inline">
          <label className="sa-grow">
            Channel or group
            <input
              className="input"
              required
              maxLength={500}
              placeholder="@telegram"
              value={name}
              onChange={e => setName(e.target.value)}
            />
          </label>
          <label className="sa-grow">
            Only posts with these words (optional)
            <input className="input" maxLength={200} value={words} onChange={e => setWords(e.target.value)} />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Search size={14} aria-hidden /> {busy ? 'Reading…' : 'Get'}
          </button>
        </div>
      </form>
      {shown && (
        <>
          <Chat chat={shown.result.chat} />
          <Posts shown={shown} />
        </>
      )}
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {shown?.result.next_before && (
        <div className="sa-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void ask(shown)}>
            {busy ? 'Reading…' : 'Older posts'}
          </button>
        </div>
      )}
    </section>
  );
}

function Chat({ chat: c }: { chat: TelegramChat }) {
  return (
    <div className="sc-ig-profile">
      {webLink(c.picture) && <Picture src={c.picture ?? ''} alt="" />}
      <div>
        <strong>{c.title}</strong> @{c.name}
        <p className="sa-help">{c.counts.join(' · ')}</p>
        {c.description && <p className="sc-ig-bio">{c.description}</p>}
        <p className="sa-help">
          <a href={c.link} target="_blank" rel="noopener noreferrer" className="btn btn-primary">
            {c.can_join ? 'Join ↗' : 'Open ↗'}
          </a>{' '}
          {c.can_join ? 'Opens Telegram. Press Join there, from your own account.' : 'Opens Telegram.'}
        </p>
      </div>
    </div>
  );
}

function Posts({ shown }: { shown: Shown }) {
  const { chat, posts } = shown.result;
  if (!posts)
    return chat.can_join ? (
      <p className="sa-muted">Telegram shows these posts only inside its app, not on the web.</p>
    ) : (
      <p className="sa-muted">This is a person or a bot, not a channel or group.</p>
    );
  if (!posts.length)
    return (
      <p className="sa-muted">
        {shown.words ? `No posts here with “${shown.words}”.` : 'This channel has no posts yet.'}
      </p>
    );
  return (
    <>
      <p className="sa-help" role="status">
        {posts.length} posts, newest first.
      </p>
      <ul className="sc-ig-grid">
        {posts.map(p => (
          <Post key={p.id} post={p} />
        ))}
      </ul>
    </>
  );
}

function Post({ post: p }: { post: TelegramPost }) {
  const image = webLink(p.image);
  const video = webLink(p.video);
  return (
    <li className="sc-ig-card">
      {(image || video) && (
        <div className="sc-ig-media sc-wide-media">
          {video ? (
            <video src={video} poster={image} controls preload="none" aria-label="Video" />
          ) : (
            <Picture src={image ?? ''} alt="" />
          )}
        </div>
      )}
      <p className="sa-help">
        {p.published_at && new Date(p.published_at).toLocaleDateString()}
        {p.views && ` · 👁 ${p.views}`}
      </p>
      {p.text ? (
        <p className="sc-tg-text">{p.text}</p>
      ) : (
        !image && !video && <p className="sa-muted">A file, poll or sticker: open it to see it.</p>
      )}
      <div className="sa-actions">
        <a href={p.link} target="_blank" rel="noopener noreferrer" className="sa-chip">
          Open
        </a>
      </div>
    </li>
  );
}
