import { useState } from 'react';
import { Copy, Download } from 'lucide-react';
import { saveBlob } from './form';

/** A list of page addresses with copy and download. */
export function UrlList({ urls, total }: { urls: string[]; total?: number }) {
  const [copied, setCopied] = useState(false);
  if (!urls.length) return <p className="sa-muted">No pages were found.</p>;
  const text = urls.join('\n');
  return (
    <>
      <div className="sa-row-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          <Copy size={14} /> {copied ? 'Copied' : 'Copy all'}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => saveBlob(new Blob([text], { type: 'text/plain' }), 'urls.txt')}
        >
          <Download size={14} /> Download .txt
        </button>
        <span className="sa-muted">
          {urls.length.toLocaleString()} pages
          {total && total > urls.length ? ` shown of ${total.toLocaleString()} found` : ''}
        </span>
      </div>
      <ul className="sc-urls sc-scroll">
        {urls.map(u => (
          <li key={u}>
            <a href={u} target="_blank" rel="noopener noreferrer">
              {u}
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}
