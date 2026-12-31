import { useState } from 'react';
import { Send, Sparkles } from 'lucide-react';
import { useRole } from '../../hooks/useRole';
import { useMt } from '../../i18n/marketing';
import { googleBusinessApi } from '../../services/api';
import type { GbpLocation } from '../../types/googleBusiness';
import { canManageOwnBusiness } from '../../utils/features';

/** Writes (optionally with AI) and publishes a "What's new" post on the chosen locations. */
export function PostsTab({ locations }: { locations: GbpLocation[] }) {
  const mt = useMt();
  const { role, allowedFeatures } = useRole();
  const canPublish = canManageOwnBusiness(role, allowedFeatures);
  const [topic, setTopic] = useState('');
  const [summary, setSummary] = useState('');
  const [url, setUrl] = useState('');
  // null = not touched yet: every location. An empty list means none.
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Something went wrong'));
    } finally {
      setBusy(false);
    }
  };

  if (!locations.length) return <p className="sa-help">{mt('Pick your locations in Settings first.')}</p>;
  const targets = chosen ?? locations.map(l => l.name);

  return (
    <section className="sa-panel sa-form">
      <fieldset>
        <legend>{mt('Write with AI (optional)')}</legend>
        <div className="sa-inline">
          <input
            className="input sa-grow"
            aria-label={mt('What is the post about')}
            placeholder={mt('e.g. Diwali opening hours, new menu item, weekend offer')}
            value={topic}
            onChange={e => setTopic(e.target.value)}
          />
          <button
            className="btn btn-secondary"
            disabled={busy || !topic.trim()}
            onClick={() => void act(async () => setSummary((await googleBusinessApi.writePost(topic)).summary))}
          >
            <Sparkles size={14} /> {mt('Write')}
          </button>
        </div>
      </fieldset>
      <label>
        {mt('Post text')}
        <textarea
          className="input"
          rows={6}
          maxLength={1500}
          value={summary}
          onChange={e => setSummary(e.target.value)}
        />
      </label>
      <label>
        {mt('"Learn more" button link (optional)')}
        <input className="input" placeholder="https://" value={url} onChange={e => setUrl(e.target.value)} />
      </label>
      {locations.length > 1 && (
        <fieldset>
          <legend>{mt('Post on')}</legend>
          {locations.map(l => (
            <label key={l.name} className="sa-check">
              <input
                type="checkbox"
                checked={targets.includes(l.name)}
                onChange={e => setChosen(e.target.checked ? [...targets, l.name] : targets.filter(n => n !== l.name))}
              />
              {l.title}
            </label>
          ))}
        </fieldset>
      )}
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}
      <div className="sa-row-actions">
        {canPublish ? (
          <button
            className="btn btn-primary"
            disabled={busy || !summary.trim() || !targets.length}
            onClick={() =>
              window.confirm(mt('Publish this post on {{n}} Google location(s)?', { n: targets.length })) &&
              void act(async () => {
                const res = await googleBusinessApi.createPost({
                  summary,
                  url: url.trim() || undefined,
                  locationNames: targets,
                });
                const failed = res.failed.map(f => `${f.location} (${f.error})`).join(', ');
                setNotice(
                  [
                    res.posted.length ? mt('Posted on {{places}}.', { places: res.posted.join(', ') }) : '',
                    failed && mt('Failed: {{list}}', { list: failed }),
                  ]
                    .filter(Boolean)
                    .join(' '),
                );
                if (!res.failed.length) setSummary('');
                // Next press: only where it did not go through. Two locations can share a title, so by name when given.
                else
                  setChosen(
                    locations
                      .filter(l =>
                        res.failed.some(f => (f.name ? f.name === l.name : f.location === (l.title || l.name))),
                      )
                      .map(l => l.name),
                  );
              })
            }
          >
            <Send size={14} /> {mt('Publish post')}
          </button>
        ) : (
          <p className="sa-help">{mt('Only an admin can publish posts.')}</p>
        )}
      </div>
    </section>
  );
}
