import { useCallback, useState } from 'react';
import { Check, CheckCheck, Pencil, X } from 'lucide-react';
import { salesAgentApi } from '../../services/api';
import type { SalesOutboxItem } from '../../types/salesAgent';
import { Modal } from '../Modal';
import { who } from './format';
import { FilterPills } from './FilterPills';
import { ShowMore } from './ShowMore';
import { usePages } from './usePages';

const FILTERS = [
  { value: 'pending_review', label: 'Waiting for approval' },
  { value: 'approved', label: 'Scheduled' },
  { value: 'sent', label: 'Sent' },
  { value: 'failed', label: 'Failed' },
  { value: '', label: 'All' },
];

const EMPTY: Record<string, string> = {
  pending_review:
    'Nothing to approve. New messages appear here after the agent writes them (use Run now to write them sooner).',
  approved: 'Nothing scheduled to send.',
  sent: 'Nothing sent yet.',
  failed: 'No failed messages.',
  '': 'No messages yet. Find businesses, then start outreach to the ones you pick under Prospects.',
};

export function OutboxTab({ onChange }: { onChange: () => void }) {
  const [status, setStatus] = useState('pending_review');
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<SalesOutboxItem | null>(null);

  const fetchPage = useCallback((page: number) => salesAgentApi.outbox(page, status), [status]);
  const { rows, total, reload: load, more } = usePages(fetchPage, setError);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      load();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    }
  };

  return (
    <section className="sa-panel">
      <div className="sa-toolbar">
        <FilterPills label="Show messages" options={FILTERS} value={status} onChange={setStatus} />
        {status === 'pending_review' && !!rows?.length && (
          <button
            className="btn btn-primary sa-push-right"
            onClick={() => {
              if (window.confirm(`Approve all ${total} messages? They will be sent on schedule.`)) {
                void run(() => salesAgentApi.approveAll());
              }
            }}
          >
            <CheckCheck size={14} /> Approve all ({total})
          </button>
        )}
      </div>
      {error && (
        <p className="sa-error" role="alert">
          {error}
        </p>
      )}
      {rows?.length === 0 && <p className="sa-empty">{EMPTY[status]}</p>}
      <ul className="sa-list">
        {rows?.map(r => (
          <li key={r.id} className="sa-card">
            <div className="sa-card-head">
              <strong>{who(r.prospect)}</strong>
              <span className={`sa-chip ${r.channel}`}>{r.channel}</span>
              <span className="sa-chip">{r.kind === 'reply' ? 'reply' : `step ${r.step}`}</span>
              <span className="sa-muted">
                {r.status === 'sent' && r.sentAt
                  ? `sent ${new Date(r.sentAt).toLocaleString()}`
                  : `due ${new Date(r.sendAt).toLocaleString()}`}
              </span>
            </div>
            {r.subject && <p className="sa-subject">{r.subject}</p>}
            {r.body ? (
              <p className="sa-body">{r.body}</p>
            ) : (
              <p className="sa-muted">The text was deleted with the prospect.</p>
            )}
            {r.template !== undefined && (
              <p className="sa-warn">
                {r.template
                  ? `This number may open a chat only with an approved template: "${r.template}" is sent instead of this text.`
                  : 'This number may open a chat only with an approved template, and none is chosen. Choose one in the WhatsApp settings first.'}
              </p>
            )}
            {r.error && <p className="sa-warn">{r.error}</p>}
            {(r.status === 'pending_review' || r.status === 'approved') && (
              <div className="sa-row-actions">
                {r.status === 'pending_review' && (
                  <>
                    <button className="btn btn-primary btn-sm" onClick={() => run(() => salesAgentApi.approve(r.id))}>
                      <Check size={14} /> Approve
                    </button>
                    <button className="btn btn-secondary btn-sm" onClick={() => setEditing(r)}>
                      <Pencil size={14} /> Edit
                    </button>
                  </>
                )}
                <button
                  className="btn btn-danger btn-sm"
                  onClick={() => {
                    const stop = r.status === 'approved' ? 'Cancel' : 'Reject';
                    const later = r.kind === 'sequence' ? ' Later steps to this lead are cancelled too.' : '';
                    if (window.confirm(`${stop} this message? It will not be sent.${later}`))
                      void run(() => salesAgentApi.reject(r.id));
                  }}
                >
                  <X size={14} /> {r.status === 'approved' ? 'Cancel message' : 'Reject'}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <ShowMore shown={rows?.length ?? 0} total={total} onMore={more} />
      {editing && (
        <EditModal
          item={editing}
          onClose={() => setEditing(null)}
          onSave={input =>
            run(async () => {
              await salesAgentApi.edit(editing.id, input);
              setEditing(null);
            })
          }
        />
      )}
    </section>
  );
}

function EditModal({
  item,
  onClose,
  onSave,
}: {
  item: SalesOutboxItem;
  onClose: () => void;
  onSave: (input: { subject?: string; body: string }) => void;
}) {
  const [subject, setSubject] = useState(item.subject);
  const [body, setBody] = useState(item.body);
  return (
    <Modal
      title="Edit message"
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!body.trim()} onClick={() => onSave({ subject, body })}>
            Save
          </button>
        </>
      }
    >
      <div className="sa-page sa-form">
        {item.channel === 'email' && (
          <label>
            Subject
            <input className="input" value={subject} onChange={e => setSubject(e.target.value)} />
          </label>
        )}
        <label>
          Message
          <textarea className="input" rows={8} value={body} onChange={e => setBody(e.target.value)} />
        </label>
        <p className="sa-help">Saving keeps it waiting for approval.</p>
      </div>
    </Modal>
  );
}
