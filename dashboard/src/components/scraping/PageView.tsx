import { useEffect, useState } from 'react';
import { Copy, Download, ExternalLink } from 'lucide-react';
import { scrapingApi } from '../../services/api';
import type { ScrapedPage } from '../../types/scraping';
import { ContactsPanel } from './ContactsPanel';
import { saveBlob } from './form';

const VIEWS = [
  { id: 'content', label: 'Content' },
  { id: 'contacts', label: 'Contacts' },
  { id: 'data', label: 'Data' },
  { id: 'links', label: 'Links' },
] as const;
type ViewId = (typeof VIEWS)[number]['id'] | 'shot';
const ENGINE_LABEL: Record<string, string> = { http: 'fast fetch', browser: 'browser', reader: 'reader service' };

export function Json({ label, value }: { label: string; value: unknown }) {
  return (
    <div>
      <strong>{label}</strong>
      <pre className="sc-pre">{JSON.stringify(value, null, 2)}</pre>
    </div>
  );
}

/** The page's picture; it needs the API key, so it is fetched and shown from memory. */
function Screenshot({ pageId }: { pageId: string }) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url = '';
    let live = true;
    scrapingApi.screenshot(pageId).then(
      blob => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [pageId]);
  if (failed) return <p className="sa-muted">The picture is no longer on the server.</p>;
  return src ? <img className="sc-shot" src={src} alt="Screenshot of the page" /> : <p className="sa-muted">Loading…</p>;
}

/** One page in full: its text as markdown, the contacts on it, picked and extracted data, and its links. */
export function PageView({ page }: { page: ScrapedPage }) {
  const [view, setView] = useState<ViewId>('content');
  const [copied, setCopied] = useState(false);
  const fields = Object.entries(page.fields ?? {});
  const count: Record<ViewId, number> = {
    content: 0,
    contacts: page.contacts.emails.length + page.contacts.phones.length + page.contacts.socials.length,
    data: fields.length + (page.extract !== undefined ? 1 : 0) + (page.structured?.length ?? 0),
    links: page.linkCount ?? page.links?.length ?? 0,
    shot: 0,
  };
  const views = page.screenshot ? [...VIEWS, { id: 'shot' as const, label: 'Picture' }] : VIEWS;
  const change = page.change;
  const copy = async () => {
    await navigator.clipboard.writeText(page.markdown);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <article className="sa-card" aria-label={`Result for ${page.url}`}>
      <div className="sa-card-head">
        <strong>{page.title || page.url}</strong>
        {page.engine && <span className="sa-chip">{ENGINE_LABEL[page.engine] ?? page.engine}</span>}
        {page.cached && <span className="sa-chip">saved copy</span>}
        <a className="sa-muted" href={page.url} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={12} aria-hidden /> {page.url}
        </a>
      </div>
      {page.error && (
        <p className="sa-error" role="alert">
          {page.error}
          {page.tried?.length ? ` Tried: ${page.tried.join(', ')}.` : ''}
        </p>
      )}
      {page.issues && (
        <p className="sa-notice" role="status">
          Check these values:{' '}
          {Object.entries(page.issues)
            .map(([name, issue]) => `${name} (${issue})`)
            .join(', ')}
          .
        </p>
      )}
      {!!page.relocated?.length && (
        <p className="sa-notice" role="status">
          The site changed: {page.relocated.join(', ')} no longer matched its selector and was found again by likeness.
          Check the value.
        </p>
      )}

      {change && (
        <div className="sa-notice" role="status">
          {change.status === 'new' && 'First time this page is read: nothing to compare it with yet.'}
          {change.status === 'same' &&
            `Nothing changed since ${change.since ? new Date(change.since).toLocaleString() : 'the last read'}.`}
          {change.status === 'changed' && (
            <details>
              <summary>
                Changed since {change.since ? new Date(change.since).toLocaleString() : 'the last read'}:{' '}
                {change.added.length} new line{change.added.length === 1 ? '' : 's'}, {change.removed.length} gone
              </summary>
              <pre className="sc-pre">
                {[...change.added.map(l => `+ ${l}`), ...change.removed.map(l => `- ${l}`)].join('\n')}
              </pre>
            </details>
          )}
        </div>
      )}

      <div className="sa-pills" role="tablist" aria-label="Parts of the result">
        {views.map(v => (
          <button
            key={v.id}
            type="button"
            role="tab"
            aria-selected={view === v.id}
            className={view === v.id ? 'sa-pill active' : 'sa-pill'}
            onClick={() => setView(v.id)}
          >
            {v.label}
            {count[v.id] ? ` (${count[v.id]})` : ''}
          </button>
        ))}
      </div>

      {view === 'content' &&
        (page.markdown ? (
          <>
            <div className="sa-row-actions">
              <button type="button" className="btn btn-secondary" onClick={copy}>
                <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => saveBlob(new Blob([page.markdown], { type: 'text/markdown' }), 'page.md')}
              >
                <Download size={14} /> Download .md
              </button>
              <span className="sa-muted">{page.markdown.length.toLocaleString()} characters</span>
            </div>
            <pre className="sc-pre sc-markdown">{page.markdown}</pre>
          </>
        ) : (
          <p className="sa-muted">No readable text came back from this page.</p>
        ))}

      {view === 'shot' && <Screenshot pageId={page.id} />}

      {view === 'contacts' && <ContactsPanel rows={[page]} />}

      {view === 'data' && (
        <div className="sa-form">
          {fields.length > 0 && (
            <div className="sa-table-wrap">
              <table className="sa-table">
                <tbody>
                  {fields.map(([name, value]) => (
                    <tr key={name}>
                      <th scope="row">{name}</th>
                      <td>
                        {value === null ? (
                          <span className="sa-muted">not found</span>
                        ) : Array.isArray(value) ? (
                          value.join('\n')
                        ) : (
                          value
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {page.extract !== undefined && <Json label="AI extraction" value={page.extract} />}
          {page.extractError && (
            <p className="sa-error" role="alert">
              AI extraction failed: {page.extractError}
            </p>
          )}
          {!!page.structured?.length && (
            <Json label="Structured data the site publishes (schema.org)" value={page.structured} />
          )}
          {page.metadata && Object.keys(page.metadata).length > 0 && (
            <Json label="Page details" value={page.metadata} />
          )}
        </div>
      )}

      {view === 'links' &&
        (page.links?.length ? (
          <ul className="sc-urls">
            {page.links.map(l => (
              <li key={l.url}>
                <a href={l.url} target="_blank" rel="noopener noreferrer">
                  {l.text || l.url}
                </a>{' '}
                <span className="sa-muted">{l.text ? l.url : ''}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="sa-muted">No links on this page.</p>
        ))}
    </article>
  );
}
