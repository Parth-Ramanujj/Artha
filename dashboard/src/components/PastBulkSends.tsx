import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { messageApi, type BatchStatusResponse, type BatchSummary } from '../services/api';

interface Props {
  sessionId: string;
  canWrite: boolean;
  onStarted: (sessionId: string, batch: BatchStatusResponse) => void;
}

/** Earlier bulk sends of this number; one that stopped half-way can be sent to the people it never tried. */
export function PastBulkSends({ sessionId, canWrite, onStarted }: Props) {
  const { t } = useTranslation();
  const batches = useQuery({
    queryKey: ['bulk-batches', sessionId],
    queryFn: () => messageApi.listBatches(sessionId),
    refetchInterval: 10_000,
  });
  const sendRest = useMutation({
    mutationFn: (batchId: string) => messageApi.sendRest(sessionId, batchId),
    onSuccess: batch => onStarted(sessionId, batch),
    onSettled: () => batches.refetch(),
  });
  if (!batches.data?.length) return null;

  const confirmRest = (b: BatchSummary) => {
    if (window.confirm(t('messageTester.batch.sendRestConfirm', { count: b.remaining }))) sendRest.mutate(b.batchId);
  };

  return (
    <section className="form-group" aria-label={t('messageTester.batch.past')}>
      <strong>{t('messageTester.batch.past')}</strong>
      {sendRest.isError && (
        <div className="batch-error" role="alert">
          {sendRest.error.message}
        </div>
      )}
      <ul className="past-batches">
        {batches.data.map(b => (
          <li key={b.batchId}>
            <div className="batch-status-row">
              <time>{new Date(b.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</time>
              <span className={`batch-badge ${b.status}`}>{t(`messageTester.batch.status.${b.status}`)}</span>
            </div>
            <div className="batch-progress-line">{t('messageTester.batch.progress', { ...b.progress })}</div>
            {b.remaining > 0 && (
              <div className="batch-status-row">
                <span>{t('messageTester.batch.remaining', { count: b.remaining })}</span>
                {canWrite && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => confirmRest(b)}
                    disabled={sendRest.isPending}
                  >
                    {t('messageTester.batch.sendRest')}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
