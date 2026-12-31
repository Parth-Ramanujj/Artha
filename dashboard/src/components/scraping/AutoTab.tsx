import { useState } from 'react';
import { Play } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import { JobView } from './JobView';

/** One link in; a list of names, phones, emails and whatever else the page says about each comes out. */
export function AutoTab({ jobId, onStarted }: { jobId?: string; onStarted: (id: string) => void }) {
  const [url, setUrl] = useState('');
  const [want, setWant] = useState('auto');
  const [maxPages, setMaxPages] = useState(100);
  const [ignoreRobots, setIgnoreRobots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onStarted((await scrapingApi.auto({ url, want, maxPages, ignoreRobots })).id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="sa-panel">
        <p className="sa-help">
          Paste any link: a list, a table, a member directory, one profile or a company&apos;s home page. You get names,
          phone numbers, emails, addresses and the other details written there, in one table to download for Excel.
        </p>
        <form className="sa-form" onSubmit={submit}>
          <label>
            Link
            <input
              className="input"
              required
              maxLength={2000}
              placeholder="https://example.com/members"
              value={url}
              onChange={e => setUrl(e.target.value)}
            />
          </label>
          <details className="sa-more">
            <summary>If it picks the wrong thing or stops too early</summary>
            <div className="sa-form">
              <div className="sa-form sa-inline">
                <label className="sa-grow">
                  What to take
                  <select className="input" value={want} onChange={e => setWant(e.target.value)}>
                    <option value="auto">Decide by the page</option>
                    <option value="list">The list on this page</option>
                    <option value="site">The contact details of this website</option>
                  </select>
                </label>
                <label className="sa-narrow">
                  Pages at most
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={500}
                    value={maxPages}
                    onChange={e => setMaxPages(Number(e.target.value) || 1)}
                  />
                </label>
              </div>
              <label className="sa-check">
                <input type="checkbox" checked={ignoreRobots} onChange={e => setIgnoreRobots(e.target.checked)} />
                Ignore robots.txt (only for a site you own or may read this way)
              </label>
            </div>
          </details>
          <div>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Play size={14} /> {busy ? 'Starting…' : 'Get the details'}
            </button>
          </div>
          {error && (
            <p className="sa-error" role="alert">
              {error}
            </p>
          )}
        </form>
      </section>
      {jobId && <JobView key={jobId} jobId={jobId} />}
    </>
  );
}
