import { useState } from 'react';
import { Play } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { ScrapeJob } from '../../types/scraping';
import { EMPTY_OPTIONS, splitList, toPageOptions } from './form';
import { JobView } from './JobView';
import { OptionsFields } from './OptionsFields';

export type JobMode = 'crawl' | 'batch' | 'search';

const COPY: Record<JobMode, { help: string; button: string }> = {
  crawl: {
    help: 'Reads a whole website page by page: it starts from the address you give and its sitemap, follows the links, and keeps every page. It stays under the address you give (example.com/blog reads only the blog) unless you choose the whole site, and it respects the site’s robots.txt.',
    button: 'Start reading the site',
  },
  batch: {
    help: 'Reads a list of pages you already have, up to 500, one address per line.',
    button: 'Read these pages',
  },
  search: {
    help: 'Searches the web for your words (free, no key needed) and reads the top results in full.',
    button: 'Search and read',
  },
};

/** Starts a background scrape (a site crawl, a URL list or a web search) and shows it running. */
export function JobTab({ mode, jobId, onStarted }: { mode: JobMode; jobId?: string; onStarted: (id: string) => void }) {
  const [text, setText] = useState('');
  const [limit, setLimit] = useState(mode === 'search' ? 5 : 50);
  const [maxDepth, setMaxDepth] = useState(3);
  const [entireSite, setEntireSite] = useState(false);
  const [allowSubdomains, setAllowSubdomains] = useState(false);
  const [ignoreRobots, setIgnoreRobots] = useState(false);
  const [includePaths, setIncludePaths] = useState('');
  const [excludePaths, setExcludePaths] = useState('');
  const [options, setOptions] = useState(EMPTY_OPTIONS);
  const [webhook, setWebhook] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = (): Promise<ScrapeJob> => {
    const pageOptions = toPageOptions(options);
    const webhookUrl = webhook.trim() || undefined;
    if (mode === 'batch') return scrapingApi.batch(splitList(text), pageOptions, webhookUrl);
    if (mode === 'search') return scrapingApi.search(text, limit, pageOptions, webhookUrl);
    return scrapingApi.crawl({
      url: text,
      limit,
      maxDepth,
      entireSite,
      allowSubdomains,
      ignoreRobots,
      ...(splitList(includePaths).length ? { includePaths: splitList(includePaths) } : {}),
      ...(splitList(excludePaths).length ? { excludePaths: splitList(excludePaths) } : {}),
      options: pageOptions,
      webhookUrl,
    });
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onStarted((await start()).id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">{COPY[mode].help}</p>
      <form className="sa-form" onSubmit={submit}>
        {mode === 'batch' ? (
          <label>
            Web addresses, one per line
            <textarea
              className="input"
              required
              rows={6}
              placeholder={'https://example.com/a\nhttps://example.com/b'}
              value={text}
              onChange={e => setText(e.target.value)}
            />
          </label>
        ) : (
          <div className="sa-form sa-inline">
            <label className="sa-grow">
              {mode === 'crawl' ? 'Website address' : 'What are you looking for?'}
              <input
                className="input"
                required
                maxLength={mode === 'crawl' ? 2000 : 300}
                placeholder={mode === 'crawl' ? 'https://example.com' : 'e.g. best CRM for real estate agents'}
                value={text}
                onChange={e => setText(e.target.value)}
              />
            </label>
            <label className="sa-narrow">
              {mode === 'crawl' ? 'Pages at most' : 'Results to read'}
              <input
                className="input"
                type="number"
                min={1}
                max={mode === 'crawl' ? 1000 : 20}
                value={limit}
                onChange={e => setLimit(Number(e.target.value) || 1)}
              />
            </label>
            {mode === 'crawl' && (
              <label className="sa-narrow">
                Clicks deep
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={10}
                  title="How many links away from the start page to go"
                  value={maxDepth}
                  onChange={e => setMaxDepth(Number(e.target.value) || 0)}
                />
              </label>
            )}
          </div>
        )}
        {mode === 'crawl' && (
          <>
            <label className="sa-check">
              <input type="checkbox" checked={entireSite} onChange={e => setEntireSite(e.target.checked)} />
              The whole site, not only pages under this address
            </label>
            <details className="sa-more">
              <summary>Which pages</summary>
              <div className="sa-form">
                <div className="sa-form sa-inline">
                  <label className="sa-grow">
                    Only these paths (comma separated, * = anything)
                    <input
                      className="input"
                      placeholder="/blog/*, /products/*"
                      value={includePaths}
                      onChange={e => setIncludePaths(e.target.value)}
                    />
                  </label>
                  <label className="sa-grow">
                    Skip these paths
                    <input
                      className="input"
                      placeholder="/tag/*, /login"
                      value={excludePaths}
                      onChange={e => setExcludePaths(e.target.value)}
                    />
                  </label>
                </div>
                <label className="sa-check">
                  <input
                    type="checkbox"
                    checked={allowSubdomains}
                    onChange={e => setAllowSubdomains(e.target.checked)}
                  />
                  Include subdomains (shop.example.com, blog.example.com)
                </label>
                <label className="sa-check">
                  <input type="checkbox" checked={ignoreRobots} onChange={e => setIgnoreRobots(e.target.checked)} />
                  Ignore robots.txt (only for a site you own)
                </label>
              </div>
            </details>
          </>
        )}
        <OptionsFields value={options} onChange={setOptions} />
        <label>
          Tell another system when it finishes (webhook address, optional)
          <input
            className="input"
            type="url"
            maxLength={2000}
            placeholder="https://your-system.example/hooks/scrape-done"
            value={webhook}
            onChange={e => setWebhook(e.target.value)}
          />
        </label>
        <div>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Play size={14} /> {busy ? 'Starting…' : COPY[mode].button}
          </button>
        </div>
      </form>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {jobId && <JobView key={jobId} jobId={jobId} />}
    </section>
  );
}
