import { useState } from 'react';
import { Play } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import { JobView } from './JobView';

type Paging = 'auto' | 'number' | 'button' | 'scroll';

/** Reads a table that goes on over many pages into one list to look at and download. */
export function TableTab({ jobId, onStarted }: { jobId?: string; onStarted: (id: string) => void }) {
  const [url, setUrl] = useState('');
  const [maxPages, setMaxPages] = useState(100);
  const [paging, setPaging] = useState<Paging>('auto');
  const [pattern, setPattern] = useState('');
  const [nextSelector, setNextSelector] = useState('');
  const [tableSelector, setTableSelector] = useState('');
  const [ignoreRobots, setIgnoreRobots] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const job = await scrapingApi.table({
        url,
        maxPages,
        ignoreRobots,
        ...(tableSelector.trim() && { tableSelector: tableSelector.trim() }),
        ...(paging === 'number' && { pageUrlPattern: pattern.trim() }),
        ...(paging === 'button' && { nextSelector: nextSelector.trim() }),
        ...(paging === 'scroll' && { infiniteScroll: true }),
      });
      onStarted(job.id);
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
          Reads the biggest table on a page and the same table on all the pages after it, into one list you can download
          for Excel. It finds the Next link or button by itself, and tells you when rows may be missing.
        </p>
        <form className="sa-form" onSubmit={submit}>
          <div className="sa-form sa-inline">
            <label className="sa-grow">
              Address of the page with the table
              <input
                className="input"
                required
                maxLength={2000}
                placeholder="https://example.com/members"
                value={url}
                onChange={e => setUrl(e.target.value)}
              />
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
          <details className="sa-more">
            <summary>If it does not find all pages or the right table</summary>
            <div className="sa-form">
              <label>
                How the list goes on
                <select className="input" value={paging} onChange={e => setPaging(e.target.value as Paging)}>
                  <option value="auto">Find the Next link or button by itself</option>
                  <option value="number">The page number is in the address</option>
                  <option value="button">A button I point to</option>
                  <option value="scroll">More rows load while scrolling</option>
                </select>
              </label>
              {paging === 'number' && (
                <label>
                  The address, with {'{page}'} where the number goes
                  <input
                    className="input"
                    required
                    maxLength={2000}
                    pattern=".*\{page\}.*"
                    title="Put {page} where the page number goes"
                    placeholder="https://example.com/members?page={page}"
                    value={pattern}
                    onChange={e => setPattern(e.target.value)}
                  />
                </label>
              )}
              {paging === 'button' && (
                <label>
                  The button (CSS selector)
                  <input
                    className="input"
                    required
                    maxLength={300}
                    placeholder=".pagination .next"
                    value={nextSelector}
                    onChange={e => setNextSelector(e.target.value)}
                  />
                </label>
              )}
              <label>
                The table (CSS selector, optional)
                <input
                  className="input"
                  maxLength={300}
                  placeholder="#members-table"
                  value={tableSelector}
                  onChange={e => setTableSelector(e.target.value)}
                />
              </label>
              <label className="sa-check">
                <input type="checkbox" checked={ignoreRobots} onChange={e => setIgnoreRobots(e.target.checked)} />
                Ignore robots.txt (only for a site you own or may read this way)
              </label>
            </div>
          </details>
          <div>
            <button className="btn btn-primary" type="submit" disabled={busy}>
              <Play size={14} /> {busy ? 'Starting…' : 'Read the table'}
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
