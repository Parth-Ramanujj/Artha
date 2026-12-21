import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { InstagramFoundAccount, SocialAccount } from '../../types/socialAutomation';
import { instagramUsername } from '../../utils/instagramUsername';
import { InstagramPostCard } from './InstagramPostCard';

const MAX_CHOICES = [50, 200, 1000] as const;

/**
 * Public posts of any Instagram Business or Creator account, through Meta's official Business Discovery
 * API and one of the business's own Instagram accounts. Extract downloads them as a ZIP.
 */
export function InstagramPostFinder({ accounts }: { accounts: SocialAccount[] }) {
  const mt = useMt();
  const instagram = accounts.filter(a => a.platform === 'instagram');
  const [accountId, setAccountId] = useState(instagram[0]?.id ?? '');
  const [input, setInput] = useState('');
  const [max, setMax] = useState<number>(200);
  const [result, setResult] = useState<InstagramFoundAccount | null>(null);
  const [busy, setBusy] = useState<'search' | 'extract' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const username = instagramUsername(input);

  const run = async (kind: 'search' | 'extract') => {
    // Extract always downloads the account on screen, even if the box was edited since.
    const target = kind === 'extract' ? result?.username : username;
    if (!target) return;
    setBusy(kind);
    setMessage(null);
    try {
      if (kind === 'search') {
        setResult(null);
        setResult(await socialAutomationApi.instagramPosts(accountId, target, max));
      } else {
        const url = URL.createObjectURL(await socialAutomationApi.instagramPostsZip(accountId, target, max));
        const a = document.createElement('a');
        a.href = url;
        a.download = `${target}_instagram_posts.zip`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : mt('Search failed'));
    } finally {
      setBusy(null);
    }
  };

  if (!instagram.length)
    return <div className="sa-panel">{mt('Connect an Instagram account to plan its content.')}</div>;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <form
        className="sa-panel"
        style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}
        onSubmit={e => {
          e.preventDefault();
          void run('search');
        }}
      >
        <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Instagram Post Finder')}</h3>
        <p className="sa-help">
          {mt(
            "Type the username of a public Business or Creator account to see all its posts. It uses Meta's official Business Discovery API through your connected account (Facebook Login). Personal and private accounts cannot be seen, and follower lists are not available.",
          )}
        </p>
        <div className="sa-actions" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
          {instagram.length > 1 && (
            <select aria-label={mt('Instagram account')} value={accountId} onChange={e => setAccountId(e.target.value)}>
              {instagram.map(a => (
                <option key={a.id} value={a.id}>
                  {a.accountName}
                </option>
              ))}
            </select>
          )}
          <input
            aria-label={mt('Instagram username')}
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="@natgeo"
          />
          <select aria-label={mt('How many posts')} value={max} onChange={e => setMax(Number(e.target.value))}>
            {MAX_CHOICES.map(n => (
              <option key={n} value={n}>
                {mt('Up to {{n}} posts', { n })}
              </option>
            ))}
          </select>
          <button type="submit" className="btn btn-primary" disabled={!!busy || !username}>
            {busy === 'search' ? mt('Searching…') : mt('Search')}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void run('extract')}
            disabled={!!busy || !result}
            title={mt('Download the posts as a ZIP: JSON, CSV and the photos and videos')}
          >
            {busy === 'extract' ? mt('Preparing the ZIP…') : mt('Extract (ZIP)')}
          </button>
        </div>
        {input.trim() && !username && <p className="sa-help">{mt('Enter one Instagram username')}</p>}
        {busy === 'extract' && (
          <p className="sa-help" role="status">
            {mt('Downloading every photo and video can take a few minutes for a large account.')}
          </p>
        )}
        {message && (
          <p className="sa-error" role="alert">
            {message}
          </p>
        )}
      </form>
      {result && <FoundAccount result={result} />}
    </div>
  );
}

function FoundAccount({ result }: { result: InstagramFoundAccount }) {
  const mt = useMt();
  const n = (v: number | null) => (v === null ? '?' : v.toLocaleString());
  return (
    <section className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <header style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
        {result.profilePictureUrl && (
          <img
            src={result.profilePictureUrl}
            alt=""
            width={56}
            height={56}
            referrerPolicy="no-referrer"
            style={{ borderRadius: '50%' }}
          />
        )}
        <div>
          <strong>
            {result.name ?? result.username} · @{result.username}
          </strong>
          <p className="sa-help" style={{ margin: 0 }}>
            {mt('{{followers}} followers · {{following}} following · {{posts}} posts', {
              followers: n(result.followersCount),
              following: n(result.followsCount),
              posts: n(result.mediaCount),
            })}
          </p>
          {result.biography && (
            <p className="sa-help" style={{ margin: 0, whiteSpace: 'pre-line' }}>
              {result.biography}
            </p>
          )}
        </div>
      </header>
      <p className="sa-help" role="status">
        {result.complete
          ? mt('{{n}} posts fetched (all of them).', { n: result.posts.length })
          : mt('{{n}} posts fetched. The account has more: choose a higher maximum to get them.', {
              n: result.posts.length,
            })}
      </p>
      <ul className="ig-finder-grid">
        {result.posts.map(p => (
          <InstagramPostCard key={p.id} post={p} />
        ))}
      </ul>
    </section>
  );
}
