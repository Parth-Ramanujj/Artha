import { useEffect, useState } from 'react';
import { Download, Play, Square } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { PageRow, ScrapedPage, ScrapeJob } from '../../types/scraping';
import { ContactsPanel } from './ContactsPanel';
import { saveBlob } from './form';
import { Json, PageView } from './PageView';
import { LINE_STATUS } from './profile';
import { TableResult } from './TableResult';
import { UrlList } from './UrlList';

const STATUS_LABEL: Record<ScrapeJob['status'], string> = {
  running: 'Running',
  done: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  interrupted: 'Interrupted by a server restart',
};
const FORMATS = [
  { id: 'csv', label: 'Excel (CSV)' },
  { id: 'json', label: 'JSON' },
  { id: 'md', label: 'Markdown' },
] as const;

/** A background scrape: live progress while it runs, then its pages, contacts, downloads and each page in full. */
export function JobView({ jobId, onFinished }: { jobId: string; onFinished?: () => void }) {
  const [job, setJob] = useState<ScrapeJob | null>(null);
  const [rows, setRows] = useState<PageRow[]>([]);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<ScrapedPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Counted up when a stopped job is continued, so the polling starts again.
  const [run, setRun] = useState(0);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const tick = async () => {
      try {
        const j = await scrapingApi.job(jobId);
        // These save no pages.
        const listed = ['map', 'agent', 'profile'].includes(j.kind) ? null : await scrapingApi.pages(jobId);
        if (!alive) return;
        setJob(j);
        if (listed) {
          setRows(listed.pages);
          setTotal(listed.total);
        }
        if (j.status === 'running') timer = window.setTimeout(tick, 2000);
        else onFinished?.();
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : 'Could not load this scrape');
      }
    };
    void tick();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // onFinished is a fresh function every render; the poll belongs to the job alone.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId, run]);

  const run_ = (fn: () => Promise<unknown>) => {
    setError(null);
    fn().catch((err: Error) => setError(err.message));
  };

  if (!job) return error ? <p className="sa-error">{error}</p> : <p className="sa-muted">Loading…</p>;
  const running = job.status === 'running';
  const isTable = job.kind === 'table' || job.kind === 'auto';
  const read = job.done + job.failed;
  const canContinue = !running && job.status !== 'done' && (job.kind === 'crawl' || job.kind === 'batch');

  return (
    <section className="sa-panel" aria-label="Scrape progress and results">
      <div className="sa-card-head">
        <strong>{STATUS_LABEL[job.status]}</strong>
        <span className="sa-muted">
          {job.kind === 'agent'
            ? `${job.done} step${job.done === 1 ? '' : 's'}`
            : job.kind === 'profile'
              ? `${job.done} built${job.failed ? `, ${job.failed} not built` : ''}${running ? ` of ${job.found}` : ''}`
              : `${job.done} read${job.failed ? `, ${job.failed} failed` : ''}${running && job.found > read ? ` of ${job.found} found so far` : ''}`}
        </span>
        {running && (
          <button
            type="button"
            className="btn btn-secondary sa-push-right"
            onClick={() => run_(() => scrapingApi.stop(job.id).then(setJob))}
          >
            <Square size={14} /> Stop
          </button>
        )}
        {canContinue && (
          <button
            type="button"
            className="btn btn-secondary sa-push-right"
            title="Reads the pages that are still missing; the ones already saved are not fetched again"
            onClick={() =>
              run_(() =>
                scrapingApi.resume(job.id).then(j => {
                  setJob(j);
                  setRun(n => n + 1);
                }),
              )
            }
          >
            <Play size={14} /> Continue
          </button>
        )}
      </div>
      {running && (
        <>
          <progress
            className="sc-progress"
            max={Math.max(job.found, 1)}
            value={job.kind === 'agent' ? undefined : read}
            aria-label="Progress"
          />
          <p className="sa-muted sa-ellipsis sc-wide" role="status">
            {job.progress}
          </p>
        </>
      )}
      {(job.error || error) && (
        <p className="sa-error" role="alert">
          {job.error || error}
        </p>
      )}

      {job.kind === 'agent' && job.result && (
        <>
          {job.result.answer && (
            <p className={job.result.success ? 'sa-notice sc-answer' : 'sa-error sc-answer'}>{job.result.answer}</p>
          )}
          {job.result.data !== undefined && job.result.data !== null && <Json label="Data" value={job.result.data} />}
          {!!job.result.steps?.length && (
            <details className="sa-more" open={running}>
              <summary>What the AI did ({job.result.steps.length} steps)</summary>
              <ol className="sc-urls">
                {job.result.steps.map(s => (
                  <li key={s.step}>
                    {s.goal && <strong>{s.goal}: </strong>}
                    {s.action} → {s.outcome}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </>
      )}
      {job.kind === 'map' && job.result?.urls && <UrlList urls={job.result.urls} />}
      {isTable && job.result && <TableResult result={job.result} running={running} />}
      {job.kind === 'research' && job.result?.report && (
        <>
          <pre className="sc-pre sc-markdown">{job.result.report}</pre>
          <strong>Sources</strong>
          <ol className="sc-urls">
            {job.result.sources?.map(s => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.title || s.url}
                </a>
              </li>
            ))}
          </ol>
        </>
      )}

      {job.kind === 'profile' && job.result && (
        <>
          <ul className="sc-urls">
            {job.result.lines?.map((l, i) => (
              <li key={i}>
                <strong>{l.name || l.line}</strong>: {LINE_STATUS[l.status]} {l.note}
              </li>
            ))}
          </ul>
          {job.result.note && (
            <p className="sa-error" role="alert">
              {job.result.note}
            </p>
          )}
        </>
      )}

      {rows.length > 0 && (
        <>
          <div className="sa-row-actions">
            {FORMATS.map(f => (
              <button
                key={f.id}
                type="button"
                className="btn btn-secondary"
                onClick={() => run_(async () => saveBlob(await scrapingApi.exportJob(job.id, f.id), `scrape.${f.id}`))}
              >
                <Download size={14} /> {f.label}
              </button>
            ))}
          </div>
          {job.kind !== 'scrape' && !isTable && (
            <details className="sa-more">
              <summary>Contacts found on these pages</summary>
              <ContactsPanel rows={rows} />
            </details>
          )}
          {!isTable && (
            <div className="sa-table-wrap">
              <table className="sa-table">
                <thead>
                  <tr>
                    <th>Page</th>
                    <th>Result</th>
                    <th>Contacts</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.id}>
                      <td>
                        <div className="sa-ellipsis sc-wide">{r.title || r.url}</div>
                        <div className="sa-muted sa-ellipsis sc-wide">{r.url}</div>
                      </td>
                      <td>
                        {r.error ? (
                          <span className="sa-error">{r.error}</span>
                        ) : (
                          `${r.chars.toLocaleString()} characters`
                        )}
                        {r.issues && <span className="sa-chip">check: {Object.keys(r.issues).join(', ')}</span>}
                        {r.change && r.change !== 'same' && <span className="sa-chip">{r.change}</span>}
                      </td>
                      <td>{r.contacts.emails.length + r.contacts.phones.length + r.contacts.socials.length || ''}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => run_(() => scrapingApi.page(r.id).then(setOpen))}
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!running && !isTable && total > rows.length && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                run_(() =>
                  scrapingApi.pages(job.id, rows.length).then(more => setRows(prev => [...prev, ...more.pages])),
                )
              }
            >
              Show more ({total - rows.length} left)
            </button>
          )}
        </>
      )}
      {open && <PageView key={open.id} page={open} />}
    </section>
  );
}
