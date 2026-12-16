import { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { SalesConversation } from '../../types/salesAgent';
import { who } from './format';

const STATUS_LABEL: Record<SalesConversation['status'], string> = {
  open: 'Agent handles it',
  needs_human: 'Needs a person',
  closed: 'Closed',
};

export function ConversationsTab({ onChange }: { onChange: () => void }) {
  const [rows, setRows] = useState<SalesConversation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<string | null>(null);

  const load = useCallback(() => {
    salesAgentApi
      .conversations()
      .then(setRows)
      .catch((err: Error) => setError(err.message));
  }, []);
  useEffect(load, [load]);

  const setStatus = async (id: string, status: SalesConversation['status']) => {
    try {
      await salesAgentApi.setConversationStatus(id, status);
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update');
    }
  };

  const reply = async (id: string) => {
    setSending(id);
    setError(null);
    try {
      await salesAgentApi.replyInConversation(id, drafts[id].trim());
      setDrafts(d => ({ ...d, [id]: '' }));
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not send');
    } finally {
      setSending(null);
    }
  };

  return (
    <section className="sa-panel">
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {rows?.length === 0 && (
        <p className="sa-empty">No conversations yet. They start when a prospect replies to a message.</p>
      )}
      <ul className="sa-list">
        {/* Replies that need a person first. */}
        {rows
          ?.slice()
          .sort((a, b) => Number(b.status === 'needs_human') - Number(a.status === 'needs_human'))
          .map(c => (
          <li key={c.id} className={`sa-card ${c.status === 'needs_human' ? 'attention' : ''}`}>
            <div className="sa-card-head">
              <strong>{who(c.prospect)}</strong>
              <span className={`sa-chip ${c.channel}`}>{c.channel}</span>
              {c.intent && <span className="sa-chip">{c.intent}</span>}
              <span className="sa-muted">{c.stage.replace(/_/g, ' ')}</span>
              <select
                className="input input-sm"
                aria-label="Conversation owner"
                value={c.status}
                onChange={e => setStatus(c.id, e.target.value as SalesConversation['status'])}
              >
                {Object.entries(STATUS_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <ol className="sa-thread">
              {c.thread.slice(-8).map((m, i) => (
                <li key={i} className={m.from}>
                  <span className="sa-muted">
                    {m.from === 'agent' ? 'You' : 'Prospect'} · {new Date(m.at).toLocaleString()}
                  </span>
                  <p>{m.text}</p>
                </li>
              ))}
            </ol>
            {c.prospect && c.prospect.status !== 'opted_out' && (
              <form
                className="sa-form"
                onSubmit={e => {
                  e.preventDefault();
                  void reply(c.id);
                }}
              >
                <textarea
                  className="input"
                  rows={2}
                  maxLength={4000}
                  aria-label={`Reply to ${who(c.prospect)}`}
                  placeholder="Write a reply yourself"
                  value={drafts[c.id] ?? ''}
                  onChange={e => setDrafts(d => ({ ...d, [c.id]: e.target.value }))}
                />
                <div>
                  <button className="btn btn-secondary" disabled={!drafts[c.id]?.trim() || sending !== null}>
                    <Send size={14} /> {sending === c.id ? 'Sending…' : 'Send reply'}
                  </button>
                </div>
              </form>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
