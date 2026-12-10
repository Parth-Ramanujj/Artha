import { useState } from 'react';
import { BookOpen, Bot, Map as MapIcon } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { MapResult } from '../../types/scraping';
import { JobView } from './JobView';
import { UrlList } from './UrlList';
import { useHasProxy } from './useHasProxy';

/** Lists a site's page addresses without reading the pages. */
export function MapTab() {
  const [url, setUrl] = useState('');
  const [search, setSearch] = useState('');
  const [allowSubdomains, setAllowSubdomains] = useState(false);
  const [result, setResult] = useState<MapResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setResult(
        await scrapingApi.map({
          url,
          allowSubdomains,
          limit: 5000,
          ...(search.trim() ? { search: search.trim() } : {}),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not map the site');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        Finds every page address of a website from its sitemap and start page, in seconds and without reading the pages.
        Use it to see how big a site is, or to pick addresses for the URL list tab.
      </p>
      <form className="sa-form" onSubmit={submit}>
        <div className="sa-form sa-inline">
          <label className="sa-grow">
            Website address
            <input
              className="input"
              required
              maxLength={2000}
              placeholder="https://example.com"
              value={url}
              onChange={e => setUrl(e.target.value)}
            />
          </label>
          <label>
            Only addresses containing (optional)
            <input
              className="input"
              maxLength={100}
              placeholder="e.g. blog"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <MapIcon size={14} /> {busy ? 'Looking…' : 'Find pages'}
          </button>
        </div>
        <label className="sa-check">
          <input type="checkbox" checked={allowSubdomains} onChange={e => setAllowSubdomains(e.target.checked)} />
          Include subdomains
        </label>
      </form>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {result && <UrlList urls={result.urls} total={result.total} />}
    </section>
  );
}

/** A question in, a report with sources out: it searches, reads the best pages and writes the answer. */
export function ResearchTab({ jobId, onStarted }: { jobId?: string; onStarted: (id: string) => void }) {
  const [question, setQuestion] = useState('');
  const [maxPages, setMaxPages] = useState(8);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onStarted((await scrapingApi.research(question, maxPages)).id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        Ask a question that needs several websites to answer. The AI plans the searches, reads the best pages, looks
        once more for what is missing and writes a report. Every claim carries the number of the page it came from, so
        you can check it.
      </p>
      <form className="sa-form" onSubmit={submit}>
        <label>
          Your question
          <textarea
            className="input"
            required
            rows={3}
            maxLength={1000}
            placeholder="e.g. Which CRMs do Indian real estate brokers use, and what do they cost?"
            value={question}
            onChange={e => setQuestion(e.target.value)}
          />
        </label>
        <label className="sa-narrow">
          Pages to read at most
          <input
            className="input"
            type="number"
            min={3}
            max={15}
            value={maxPages}
            onChange={e => setMaxPages(Number(e.target.value) || 3)}
          />
        </label>
        <div>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <BookOpen size={14} /> {busy ? 'Starting…' : 'Start the research'}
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

/** Gives an AI a task and a start page; it clicks, types and scrolls like a person and reports back. */
export function AgentTab({ jobId, onStarted }: { jobId?: string; onStarted: (id: string) => void }) {
  const [url, setUrl] = useState('');
  const [goal, setGoal] = useState('');
  const [maxSteps, setMaxSteps] = useState(12);
  const [vision, setVision] = useState(false);
  const [proxy, setProxy] = useState(false);
  const hasProxy = useHasProxy();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onStarted((await scrapingApi.agent({ url, goal, maxSteps, vision, proxy: proxy && hasProxy })).id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="sa-panel">
      <p className="sa-help">
        For data that needs clicking around: searching inside a site, opening tabs and menus, going through pages. Say
        what you want in plain words; the AI uses this server’s browser step by step and answers when it is done. It
        does not solve captchas, log in with guessed passwords, or pay for anything.
      </p>
      <form className="sa-form" onSubmit={submit}>
        <div className="sa-form sa-inline">
          <label className="sa-grow">
            Start at
            <input
              className="input"
              required
              maxLength={2000}
              placeholder="https://example.com"
              value={url}
              onChange={e => setUrl(e.target.value)}
            />
          </label>
          <label className="sa-narrow">
            Steps at most
            <input
              className="input"
              type="number"
              min={1}
              max={25}
              value={maxSteps}
              onChange={e => setMaxSteps(Number(e.target.value) || 1)}
            />
          </label>
        </div>
        <label>
          What should it do?
          <textarea
            className="input"
            required
            rows={3}
            maxLength={2000}
            placeholder="e.g. Open the pricing page and list every plan with its monthly price"
            value={goal}
            onChange={e => setGoal(e.target.value)}
          />
        </label>
        <label className="sa-check">
          <input type="checkbox" checked={vision} onChange={e => setVision(e.target.checked)} />
          Let the AI see the page (pictures, charts, maps; slower and uses more AI credits)
        </label>
        {hasProxy && (
          <label className="sa-check">
            <input type="checkbox" checked={proxy} onChange={e => setProxy(e.target.checked)} />
            Browse through the proxy (for sites that block this server)
          </label>
        )}
        <div>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            <Bot size={14} /> {busy ? 'Starting…' : 'Start the AI browser'}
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
