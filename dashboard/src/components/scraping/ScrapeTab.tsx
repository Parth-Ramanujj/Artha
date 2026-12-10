import { useState } from 'react';
import { FileText } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { ScrapedPage } from '../../types/scraping';
import { EMPTY_OPTIONS, toPageOptions } from './form';
import { OptionsFields } from './OptionsFields';
import { PageView } from './PageView';

/** Reads one page and shows it at once. */
export function ScrapeTab() {
  const [url, setUrl] = useState('');
  const [options, setOptions] = useState(EMPTY_OPTIONS);
  const [page, setPage] = useState<ScrapedPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setPage(await scrapingApi.scrape(url, toPageOptions(options)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read the page');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        Paste any web address to get its content as clean text, plus the emails, phone numbers, social profiles, links
        and data on it. A simple page takes a second; one that needs a real browser can take up to a minute.
      </p>
      <form className="sa-form" onSubmit={submit}>
        <div className="sa-form sa-inline">
          <label className="sa-grow">
            Web address
            <input
              className="input"
              required
              maxLength={2000}
              placeholder="https://example.com/pricing"
              value={url}
              onChange={e => setUrl(e.target.value)}
            />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <FileText size={14} /> {busy ? 'Reading…' : 'Read page'}
          </button>
        </div>
        <OptionsFields value={options} onChange={setOptions} />
      </form>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {page && <PageView key={page.id} page={page} />}
    </section>
  );
}
