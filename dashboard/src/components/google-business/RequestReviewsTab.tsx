import { useCallback, useEffect, useState } from 'react';
import { Copy, Send } from 'lucide-react';
import { googleBusinessApi } from '../../services/api';
import { useSessionsQuery } from '../../hooks/queries';
import type { GbpLocation } from '../../types/googleBusiness';
import { LoadError } from '../LoadError';

/** Sent a few at a time: each call stays short, and the list always shows who is still left. */
const BATCH = 5;

/** "Name, phone" or just "phone" per line → contacts, with the line they came from. */
function parseContacts(raw: string): Array<{ name: string; phone: string; line: string }> {
  return raw
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const parts = line.split(/[,\t;]/).map(p => p.trim());
      const phone = parts.find(p => /\d{8,}/.test(p.replace(/\D/g, ''))) ?? '';
      return { name: parts.filter(p => p !== phone).join(' '), phone, line };
    })
    .filter(c => c.phone);
}

/** Sends customers the Google "write a review" link over WhatsApp. */
export function RequestReviewsTab({ locations }: { locations: GbpLocation[] }) {
  const { data: allSessions, isError: sessionsFailed, refetch: reloadSessions } = useSessionsQuery();
  const sessions = (allSessions ?? []).filter(s => s.status === 'ready');
  const [sessionId, setSessionId] = useState('');
  const [locationName, setLocationName] = useState('');
  const [message, setMessage] = useState('');
  const [list, setList] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [loadError, setLoadError] = useState<string | null>(null);

  const loadMessage = useCallback(() => {
    googleBusinessApi
      .getConfig()
      .then(res => {
        setMessage(m => m || res.config.reviewRequestTemplate);
        setLoadError(null);
      })
      .catch((err: Error) => setLoadError(`Could not load your saved message: ${err.message}`));
  }, [setMessage]);
  useEffect(loadMessage, [loadMessage]);

  const location = locations.find(l => l.name === locationName) ?? locations[0];
  const contacts = parseContacts(list);

  const send = async () => {
    const from = sessions.find(s => s.id === sessionId)?.name;
    if (
      !window.confirm(
        `Ask ${contacts.length} customer(s) on WhatsApp for a Google review of ${location?.title}, from ${from}?`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      let sent = 0;
      const failed: Array<{ phone: string; error: string }> = [];
      const keep: string[] = [];
      for (let i = 0; i < contacts.length; i += BATCH) {
        const batch = contacts.slice(i, i + BATCH);
        const res = await googleBusinessApi.requestReviews({
          sessionId,
          locationName: location?.name,
          message,
          contacts: batch.map(({ name, phone }) => ({ name, phone })),
        });
        sent += res.sent;
        failed.push(...res.failed);
        // Whoever got the message leaves the list, so pressing Send again never messages them twice.
        const bad = new Set(res.failed.map(f => f.phone));
        keep.push(...batch.filter(c => bad.has(c.phone.replace(/\D/g, ''))).map(c => c.line));
        setList([...keep, ...contacts.slice(i + BATCH).map(c => c.line)].join('\n'));
        setNotice(`Sent ${sent} of ${contacts.length} request(s).`);
      }
      setNotice(
        `Sent ${sent} request(s).` +
          (failed.length ? ` Failed: ${failed.map(f => `${f.phone} (${f.error})`).join(', ')}` : ''),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send');
    } finally {
      setBusy(false);
    }
  };

  if (!locations.length) return <p className="sa-help">Pick your locations in Settings first.</p>;

  return (
    <section className="sa-panel sa-form">
      {location?.reviewUrl ? (
        <p className="sa-help">
          Review link for {location.title}:{' '}
          <a href={location.reviewUrl} target="_blank" rel="noreferrer">
            {location.reviewUrl}
          </a>{' '}
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-label="Copy review link"
            onClick={() => void navigator.clipboard?.writeText(location.reviewUrl)}
          >
            <Copy size={14} />
          </button>
        </p>
      ) : (
        <p className="sa-warn">
          Google gave no review link for this location yet. Pick it again in Settings to refresh it.
        </p>
      )}
      <div className="sa-grid">
        <label>
          Send from
          <select className="input" value={sessionId} onChange={e => setSessionId(e.target.value)}>
            <option value="">Choose a connected WhatsApp number</option>
            {sessions.map(s => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        {locations.length > 1 && (
          <label>
            Location
            <select className="input" value={location?.name} onChange={e => setLocationName(e.target.value)}>
              {locations.map(l => (
                <option key={l.name} value={l.name}>
                  {l.title}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {sessionsFailed && !allSessions && (
        <LoadError message="Could not load your WhatsApp numbers." onRetry={() => void reloadSessions()} />
      )}
      {loadError && <LoadError message={loadError} onRetry={loadMessage} />}
      <label>
        Message ({'{name}'} and {'{link}'} are filled in)
        <textarea className="input" rows={3} value={message} onChange={e => setMessage(e.target.value)} />
      </label>
      <label>
        Customers, one per line: name, phone with country code
        <textarea
          className="input"
          rows={6}
          placeholder={'Ravi Shah, 919876543210\n919812345678'}
          value={list}
          onChange={e => setList(e.target.value)}
        />
      </label>
      <p className="sa-help">
        {contacts.length} customer(s). Only message people who bought from you; messages go out a couple of seconds
        apart. Keep this page open until it is done.
      </p>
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
        <button
          className="btn btn-primary"
          disabled={busy || !sessionId || !contacts.length || !location?.reviewUrl}
          onClick={() => void send()}
        >
          <Send size={14} /> {busy ? 'Sending…' : `Send ${contacts.length || ''} request(s)`}
        </button>
      </div>
    </section>
  );
}
