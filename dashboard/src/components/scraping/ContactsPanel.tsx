import { useState } from 'react';
import { UserPlus } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { PageRow } from '../../types/scraping';
import { collectContacts } from './form';

type Row = Pick<PageRow, 'url' | 'title' | 'contacts'>;

/** Emails, phones and social profiles found on the pages, and one click to send the reachable ones to Sales Agent. */
export function ContactsPanel({ rows }: { rows: Row[] }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const contacts = collectContacts(rows);
  const reachable = rows.filter(r => r.contacts?.phones.length || r.contacts?.emails.length);
  if (!contacts.length) return <p className="sa-muted">No email, phone number or social profile was found.</p>;

  const addProspects = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await salesAgentApi.addProspects(
        reachable.slice(0, 1000).map(r => ({
          name: (r.title || new URL(r.url).hostname).slice(0, 200),
          phone: r.contacts.phones[0],
          email: r.contacts.emails[0],
          notes: r.url.slice(0, 1000),
        })),
      );
      setNotice(
        `Added ${res.added} to Sales Agent prospects${res.skipped ? `, ${res.skipped} were already there` : ''}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the prospects');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sa-form">
      <div className="sa-card-head">
        {contacts.slice(0, 200).map(c =>
          c.kind === 'socials' ? (
            <a
              key={c.value}
              className="sa-chip"
              href={c.value}
              target="_blank"
              rel="noopener noreferrer"
              title={`Found on ${c.url}`}
            >
              {c.value.replace(/^https?:\/\/(www\.)?/, '')}
            </a>
          ) : (
            <span
              key={c.value}
              className={`sa-chip ${c.kind === 'phones' ? 'whatsapp' : 'email'}`}
              title={`Found on ${c.url}`}
            >
              {c.value}
            </span>
          ),
        )}
      </div>
      {reachable.length > 0 && (
        <div className="sa-row-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={addProspects}>
            <UserPlus size={14} />{' '}
            {busy
              ? 'Adding…'
              : `Add ${reachable.length === 1 ? 'as a prospect' : `${reachable.length} pages as prospects`}`}
          </button>
        </div>
      )}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
