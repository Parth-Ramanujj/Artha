import { useCallback, useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { socialAutomationApi } from '../../services/api';
import type { HashtagResult } from '../../types/socialAutomation';
import { LoadError } from '../LoadError';
import { useLoad } from './useLoad';

/** Top posts and related hashtags through Meta's Hashtag Search API: 30 different hashtags per 7 days. */
export function HashtagSearch({ accountId }: { accountId: string }) {
  const mt = useMt();
  const [tag, setTag] = useState('');
  const {
    data: usage,
    error: loadError,
    reload,
  } = useLoad(
    useCallback(() => socialAutomationApi.hashtagUsage(accountId), [accountId]),
    mt('Could not load this week’s hashtags'),
  );
  const [result, setResult] = useState<HashtagResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const search = async (value = tag) => {
    setBusy(true);
    setMessage(null);
    try {
      setResult(await socialAutomationApi.searchHashtag(accountId, value));
      setTag(value);
      await reload();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : mt('Search failed'));
    } finally {
      setBusy(false);
    }
  };

  const isNew = (value: string) =>
    !!usage && !usage.hashtags.some(h => h.hashtag === value.trim().replace(/^#/, '').toLowerCase());

  return (
    <div className="sa-panel" style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <h3 style={{ margin: 0, fontSize: '1rem' }}>{mt('Hashtag ideas')}</h3>
      {loadError && <LoadError message={loadError} onRetry={() => void reload()} />}
      {usage && (
        <p className="sa-help">
          {usage.hashtags.length
            ? mt(
                "{{used}} of {{limit}} hashtags used this week (Meta's limit). Searching one of these again is free: {{tags}}",
                { used: usage.used, limit: usage.limit, tags: usage.hashtags.map(h => `#${h.hashtag}`).join(' ') },
              )
            : mt(
                "{{used}} of {{limit}} hashtags used this week (Meta's limit). Searching one of these again is free: none yet",
                { used: usage.used, limit: usage.limit },
              )}
        </p>
      )}
      <div className="sa-actions" style={{ alignItems: 'center' }}>
        <input value={tag} onChange={e => setTag(e.target.value)} placeholder="#suratfood" aria-label={mt('Hashtag')} />
        <button className="btn btn-primary" onClick={() => void search()} disabled={busy || !tag.trim()}>
          {busy ? mt('Searching…') : isNew(tag) && tag.trim() ? mt('Search (uses 1 slot)') : mt('Search')}
        </button>
      </div>
      {message && <p className="sa-help">{message}</p>}
      {result && (
        <>
          <p className="sa-help">
            {mt('#{{tag}}: top posts average {{likes}} likes and {{comments}} comments.', {
              tag: result.hashtag,
              likes: result.avgLikes ?? '?',
              comments: result.avgComments ?? '?',
            })}
          </p>
          {result.related.length > 0 && (
            <p className="sa-help">
              {mt('Used with it: {{tags}}', { tags: result.related.map(r => `#${r.tag} (${r.posts})`).join(' ') })}
            </p>
          )}
          <ul style={{ margin: 0, paddingLeft: '1.2rem' }}>
            {result.posts.map((p, i) => (
              <li key={i} className="sa-help">
                ❤ {p.likes ?? '?'} · 💬 {p.comments ?? '?'} · {p.mediaType ?? ''}{' '}
                {p.permalink && (
                  <a href={p.permalink} target="_blank" rel="noreferrer">
                    {mt('open')}
                  </a>
                )}{' '}
                {(p.caption ?? '').slice(0, 120)}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
