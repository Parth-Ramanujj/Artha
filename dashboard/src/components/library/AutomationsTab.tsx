import { useState } from 'react';
import { Pause, Pencil, Play, Plus, Trash2, Zap } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { libraryApi } from '../../services/api';
import { useSessionsQuery } from '../../hooks/queries';
import type { LibraryAutomation, LibraryItem } from '../../types/library';
import { LoadError } from '../LoadError';
import { describeSchedule, describeTarget, isFinished, runSummary } from './format';

interface Props {
  automations: LibraryAutomation[];
  items: LibraryItem[];
  onNew: () => void;
  onEdit: (a: LibraryAutomation) => void;
  onChange: () => void;
}

/** Scheduled posting: pause/resume, run now, edit, delete. */
export function AutomationsTab({ automations, items, onNew, onEdit, onChange }: Props) {
  const mt = useMt();
  const { data: sessions, isError: sessionsFailed, refetch: reloadSessions } = useSessionsQuery();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const titleOf = (id: string) => items.find(i => i.id === id)?.title ?? mt('(deleted post)');

  const act = async (id: string, fn: () => Promise<string | void>) => {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Something went wrong'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="sa-panel">
      <div className="sa-toolbar">
        <p className="sa-help sa-grow">
          {mt(
            'Post to your Status or send to chats automatically. Several posts in one automation rotate, one per run.',
          )}
        </p>
        <button className="btn btn-primary" disabled={!items.length} onClick={onNew}>
          <Plus size={14} /> {mt('New automation')}
        </button>
      </div>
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
      {sessionsFailed && !sessions && (
        <LoadError message={mt('Could not load your WhatsApp numbers.')} onRetry={() => void reloadSessions()} />
      )}
      {!automations.length ? (
        <p className="sa-help">
          {items.length
            ? mt('No automations yet.')
            : mt('Create a post in the My posts tab first, then schedule it here.')}
        </p>
      ) : (
        <ul className="sa-list">
          {automations.map(a => {
            const next = a.itemIds[a.cursor % Math.max(1, a.itemIds.length)];
            const session = sessions?.find(s => s.id === a.sessionId);
            const where = describeTarget(a.postToStatus, a.chatIds.length, mt);
            return (
              <li key={a.id} className={a.lastError ? 'sa-card attention' : 'sa-card'}>
                <div className="sa-card-head">
                  <strong>{a.name}</strong>
                  <span className={a.enabled ? 'sa-chip whatsapp' : 'sa-chip'}>
                    {a.enabled ? mt('Active') : isFinished(a) ? mt('Finished') : mt('Paused')}
                  </span>
                  <span className="sa-chip">{describeSchedule(a.schedule, mt)}</span>
                </div>
                <p className="sa-help">
                  {mt('To {{where}} from {{from}} · {{n}} post(s), next:', {
                    where,
                    from: session?.name ?? (sessions ? mt('a removed number') : mt('your number')),
                    n: a.itemIds.length,
                  })}{' '}
                  <em>{titleOf(next)}</em>
                </p>
                <p className="sa-muted">
                  {a.nextRunAt
                    ? mt('Next run {{when}}', { when: new Date(a.nextRunAt).toLocaleString() })
                    : mt('No upcoming run')}
                  {a.lastRunAt ? ` · ${mt('last run {{when}}', { when: new Date(a.lastRunAt).toLocaleString() })}` : ''}{' '}
                  · {mt('{{n}} run(s)', { n: a.runCount })}
                </p>
                {a.lastError && <p className="sa-warn">{mt('Last run: {{reason}}', { reason: a.lastError })}</p>}
                <div className="sa-row-actions">
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={busyId === a.id}
                    onClick={() =>
                      void act(a.id, () => libraryApi.toggleAutomation(a.id, !a.enabled).then(() => undefined))
                    }
                  >
                    {a.enabled ? <Pause size={14} /> : <Play size={14} />} {a.enabled ? mt('Pause') : mt('Resume')}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={busyId === a.id}
                    onClick={() => {
                      if (window.confirm(mt('Post "{{title}}" to {{where}} now?', { title: titleOf(next), where }))) {
                        void act(a.id, () => libraryApi.runAutomation(a.id).then(r => runSummary(r, mt)));
                      }
                    }}
                  >
                    <Zap size={14} /> {busyId === a.id ? mt('Running…') : mt('Run now')}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    aria-label={mt('Edit {{name}}', { name: a.name })}
                    onClick={() => onEdit(a)}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    aria-label={mt('Delete {{name}}', { name: a.name })}
                    disabled={busyId === a.id}
                    onClick={() => {
                      if (window.confirm(mt('Delete automation "{{name}}"?', { name: a.name }))) {
                        void act(a.id, () => libraryApi.deleteAutomation(a.id));
                      }
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
