import { useRef } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { timeText } from '../connections/labels';
import { useFilters, useHub } from '../hub';
import { Pager } from '../kit';
import { ALERTS, OVERVIEW, overviewApi } from './api';
import { LEVEL_LABEL } from './labels';
import type { AlertLevel, SellerAlert } from './types';
import { serverText } from '../texts/serverText';

const LEVEL_CLASS: Record<AlertLevel, string> = { error: ' is-error', warning: ' is-warn', info: '' };

export function LevelChip({ level }: { level: AlertLevel }) {
  const mt = useMt();
  return <span className={`sh-chip${LEVEL_CLASS[level]}`}>{mt(LEVEL_LABEL[level])}</span>;
}

interface Props {
  newest: SellerAlert[];
  unread: number;
  /** Whether this person may open the tab of a link. */
  opens: (link: string | null) => boolean;
}

/** The newest alerts, or with ?alerts=all every one of them. */
export function Alerts({ newest, unread, opens }: Props) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { open } = useHub();
  const { get, page, set } = useFilters();
  const heading = useRef<HTMLHeadingElement>(null);
  const showAll = get('alerts') === 'all';
  const all = useQuery({
    queryKey: [...ALERTS, 'list', page],
    queryFn: () => overviewApi.alerts({ page }),
    placeholderData: keepPreviousData,
    enabled: showAll,
    refetchInterval: 60_000, // as often as the number of new ones above it
  });
  const read = useMutation({
    mutationFn: (ids?: string[]) => overviewApi.markRead(ids),
    onError: e => toast.error(mt('Could not save'), e.message),
    onSettled: () =>
      Promise.all([qc.invalidateQueries({ queryKey: ALERTS }), qc.invalidateQueries({ queryKey: OVERVIEW })]),
  });
  const items = showAll ? all.data?.items : newest;

  return (
    <section className="sh-group" aria-labelledby="sh-overview-alerts">
      <div className="sh-bar">
        <h2 id="sh-overview-alerts" className="sh-overview-title" ref={heading} tabIndex={-1}>
          {mt('Alerts')}{' '}
          {unread > 0 && (
            <span className="sh-chip is-warn">
              {unread === 1 ? mt('1 new alert') : mt('{{count}} new alerts', { count: unread })}
            </span>
          )}
        </h2>
        <div className="sh-row">
          {unread > 0 && (
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-disabled={read.isPending}
              onClick={() => {
                if (read.isPending) return;
                read.mutate(undefined);
                heading.current?.focus(); // this button goes when nothing is new any more
              }}
            >
              {mt('Mark all as read')}
            </button>
          )}
          {(showAll || newest.length > 0) && (
            <button
              type="button"
              className="btn btn-secondary sh-small"
              onClick={() => set({ alerts: showAll ? null : 'all' })}
            >
              {showAll ? mt('Show only the newest') : mt('Show all alerts')}
            </button>
          )}
        </div>
      </div>
      {showAll && all.error && (
        <LoadError
          message={mt('Could not load the alerts: {{reason}}', { reason: serverText(mt, all.error.message) })}
          onRetry={() => void all.refetch()}
        />
      )}
      {!items && !all.error && <p role="status">{mt('Loading…')}</p>}
      {items && !items.length && (
        <p className="sh-muted">{mt('No alerts. New orders, sold out products and problems appear here.')}</p>
      )}
      {items && items.length > 0 && (
        <ul className="sh-overview-list">
          {items.map(a => (
            <li key={a.id} className={a.readAt ? undefined : 'is-unread'}>
              <div>
                <p>{serverText(mt, a.text)}</p>
                <p className="sh-row sh-muted">
                  {!a.readAt && <strong>{mt('New')}</strong>}
                  <LevelChip level={a.level} />
                  <span>{timeText(a.createdAt)}</span>
                </p>
              </div>
              {opens(a.link) && (
                <button
                  type="button"
                  className="btn btn-secondary sh-small"
                  aria-label={`${mt('Open')}: ${serverText(mt, a.text)}`}
                  onClick={() => {
                    if (!a.readAt) read.mutate([a.id]);
                    open(a.link!);
                  }}
                >
                  {mt('Open')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {showAll && all.data && (
        <Pager page={page} limit={all.data.pageSize} total={all.data.total} onPage={next => set({ page: next })} />
      )}
    </section>
  );
}
