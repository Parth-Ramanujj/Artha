import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { Modal } from '../Modal';
import { useMt } from '../../i18n/marketing';
import { libraryApi } from '../../services/api';
import type { LibraryItem, LibraryRun, LibraryTarget } from '../../types/library';
import { TargetFields } from './TargetFields';
import { describeTarget, parseChats, runSummary } from './format';

/** Sends one post right away to Status and/or chats. */
export function PostNowModal({
  item,
  onClose,
  onDone,
}: {
  item: LibraryItem;
  onClose: () => void;
  onDone: () => void;
}) {
  const mt = useMt();
  const [target, setTarget] = useState<LibraryTarget>({ sessionId: '', postToStatus: true, chatIds: [] });
  const [chats, setChats] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<LibraryRun | null>(null);

  const chatIds = parseChats(chats);
  const failed = run?.failedChatIds ?? [];
  // Once it went out, the button only comes back for the chats that did not get it.
  const done = !!run && !run.running && !failed.length;

  const finish = (latest: LibraryRun) => {
    setRun(latest);
    if (latest.running) return;
    if (latest.failedChatIds?.length) {
      setChats(latest.failedChatIds.join('\n'));
      if (latest.postedToStatus) setTarget(t => ({ ...t, postToStatus: false }));
    }
    onDone();
  };

  useEffect(() => {
    if (!run?.running) return;
    let stopped = false; // a late answer must not replace a retry that has started since
    const timer = setInterval(() => {
      libraryApi
        .runs()
        .then(runs => {
          const latest = runs.find(r => r.id === run.id);
          if (latest && !stopped) finish(latest);
        })
        .catch(() => undefined); // try again in a moment
    }, 3_000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.id, run?.running]);

  const send = async () => {
    const where = describeTarget(target.postToStatus, chatIds.length, mt);
    if (!window.confirm(mt('Post "{{title}}" to {{where}} now?', { title: item.title, where }))) return;
    setBusy(true);
    setError(null);
    try {
      finish(await libraryApi.postNow(item.id, { ...target, chatIds }));
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Could not post'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={mt('Post now: {{title}}', { title: item.title })}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>
            {run ? mt('Close') : mt('Cancel')}
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || done || !!run?.running || !target.sessionId || (!target.postToStatus && !chatIds.length)}
            onClick={() => void send()}
          >
            <Send size={14} />{' '}
            {busy || run?.running
              ? mt('Posting…')
              : failed.length
                ? mt('Try {{n}} failed again', { n: failed.length })
                : mt('Post now')}
          </button>
        </>
      }
    >
      <div className="sa-form">
        <TargetFields value={target} chatsText={chats} onChange={setTarget} onChatsText={setChats} />
        {error && (
          <p className="sa-error" role="alert">
            {error}
          </p>
        )}
        {run && (
          <p className="sa-notice" role="status">
            {run.running
              ? mt('Sending: {{done}} of {{total}} chats done. You can close this; it goes on.', {
                  done: run.sent + run.failed,
                  total: chatIds.length,
                })
              : runSummary(run, mt)}
          </p>
        )}
      </div>
    </Modal>
  );
}
