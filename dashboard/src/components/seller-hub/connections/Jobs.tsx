import { useEffect, useRef } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { rupees } from '../../../utils/walletFormat';
import { useFilters } from '../hub';
import { Pager } from '../kit';
import { keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { CONNECTIONS, connectionsApi } from './api';
import { ConnectionSelect, type ShownConnection } from './ConnectionSelect';
import { JOB_STATUS_LABEL, JOB_TYPE_LABEL, timeText } from './labels';
import type { Job, JobStatus } from './types';

const POLL_MS = 15_000;
const STATUS_CLASS: Record<JobStatus, string> = {
  queued: '',
  running: '',
  done: ' is-ready',
  dead: ' is-error',
  cancelled: '',
};
const moves = (j: Job) => j.status === 'queued' || j.status === 'running';

/** Each piece of stock, price and order news that goes to or comes from a marketplace. */
export function Jobs({ connections, connectionId }: ShownConnection) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { get, page, set } = useFilters();
  const panel = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  const filter = { connectionId, status: get('jobs'), type: get('type'), page };
  const query = (f: typeof filter) => ({
    queryKey: [...CONNECTIONS, 'jobs', f],
    queryFn: () => connectionsApi.jobs(f),
  });
  // How many wait, whatever the filters show.
  const waiting = useQuery({
    ...query({ connectionId: '', status: 'queued', type: '', page: 1 }),
    refetchInterval: q => (q.state.data?.total ? POLL_MS : false),
  });
  const waits = waiting.data?.total ?? 0;
  const jobs = useQuery({
    ...query(filter),
    placeholderData: keepPreviousData,
    refetchInterval: q => (waits || q.state.data?.items.some(moves) ? POLL_MS : false),
  });

  const list = jobs.data;
  // A row that was changed and no longer fits the filter is gone, and the keyboard focus on it too.
  useEffect(() => {
    if (!refocus.current || document.activeElement !== document.body) return;
    refocus.current = false;
    panel.current?.focus({ preventScroll: true });
  }, [list]);

  // Orders that were read take stock, and what went wrong raises alerts.
  const onSettled = () => qc.invalidateQueries({ queryKey: ['seller-hub'] });
  const onError = (e: Error) => toast.error(mt('That did not work'), e.message);
  const run = useMutation({
    mutationFn: connectionsApi.runJobs,
    onSuccess: r => toast.success(mt('{{done}} done, {{failed}} failed, {{waiting}} still waiting.', { ...r })),
    onError,
    onSettled,
  });
  const change = useMutation({
    mutationFn: ({ id, status }: Job) =>
      status === 'dead' ? connectionsApi.retryJob(id) : connectionsApi.cancelJob(id),
    onSuccess: ({ status }) => {
      refocus.current = true;
      toast.success(status === 'cancelled' ? mt('Cancelled') : mt('It is tried again soon'));
    },
    onError,
    onSettled,
  });

  const what = ({ type, payload: { sku = '', qty = 0, pricePaise = 0, orders } }: Job) => {
    if (type === 'push_stock') return mt('Stock of {{sku}}: {{qty}}', { sku, qty: qty.toLocaleString('en-IN') });
    if (type === 'push_price') return mt('Price of {{sku}}: {{price}}', { sku, price: rupees(pricePaise) });
    return orders === undefined ? mt(JOB_TYPE_LABEL[type]) : mt('Orders read: {{count}}', { count: orders });
  };
  const select = (label: string, key: string, all: string, labels: Record<string, string>) => (
    <select
      className="sh-select sh-inline"
      aria-label={label}
      value={get(key)}
      onChange={e => set({ view: 'jobs', [key]: e.target.value })}
    >
      <option value="">{all}</option>
      {keysOf(labels).map(id => (
        <option key={id} value={id}>
          {mt(labels[id])}
        </option>
      ))}
    </select>
  );
  const button = (job: Job) => {
    if (job.status !== 'dead' && job.status !== 'queued') return null;
    const text = job.status === 'dead' ? mt('Try again') : mt('Cancel');
    return (
      <button
        type="button"
        className="btn btn-secondary sh-small"
        aria-label={`${text}: ${what(job)}`}
        aria-disabled={change.isPending} // `disabled` would take the keyboard focus away
        onClick={() => {
          if (change.isPending) return;
          const question = mt(
            'Cancel this update? The marketplace keeps its old value until yours changes again or you press Sync now.',
          );
          if (job.status === 'dead' || window.confirm(question)) change.mutate(job);
        }}
      >
        {text}
      </button>
    );
  };

  const filtered = !!(filter.connectionId || filter.status || filter.type);
  return (
    <div ref={panel} tabIndex={-1} className="sh-connections-panel">
      <div className="sh-bar">
        <div className="sh-row">
          <ConnectionSelect connections={connections} connectionId={connectionId} />
          {select(mt('Status'), 'jobs', mt('Every status'), JOB_STATUS_LABEL)}
          {select(mt('Type'), 'type', mt('Every type'), JOB_TYPE_LABEL)}
        </div>
        <div className="sh-row">
          <span role="status">
            {run.isPending
              ? mt('Sending and reading, up to 15 seconds…')
              : waits
                ? mt('{{count}} waiting', { count: waits.toLocaleString('en-IN') })
                : waiting.data && mt('Nothing is waiting')}
          </span>
          <button
            type="button"
            className="btn btn-primary sh-small"
            aria-disabled={!waits || run.isPending}
            onClick={() => {
              if (waits && !run.isPending) run.mutate();
            }}
          >
            {mt('Send what waits now')}
          </button>
        </div>
      </div>
      <p className="sh-muted sh-connections-help">
        {mt(
          'Artha tries each update up to 6 times, with a longer pause each time. Then it stops and you see the reason here. Repair the cause and press Try again.',
        )}
      </p>
      {jobs.error && (
        <LoadError
          message={mt('Could not load the updates: {{reason}}', { reason: serverText(mt, jobs.error.message) })}
          onRetry={() => void jobs.refetch()}
        />
      )}
      {!list && !jobs.error && <p role="status">{mt('Loading…')}</p>}
      {list && !list.items.length && (
        <p className="sh-muted">
          {filtered || page > 1
            ? mt('Nothing here for this choice.')
            : mt('No updates yet. They appear when your stock or a price changes, and when orders are read.')}{' '}
          {(filtered || page > 1) && (
            <button
              type="button"
              className="sh-link"
              onClick={() => set({ view: 'jobs', jobs: null, type: null, connection: null })}
            >
              {mt('Show all')}
            </button>
          )}
        </p>
      )}
      {list && list.items.length > 0 && (
        <div className="sh-table-wrap" role="region" aria-label={mt('Updates')} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{mt('What')}</th>
                <th scope="col">{mt('Connection')}</th>
                <th scope="col">{mt('Status')}</th>
                <th scope="col">{mt('Tries')}</th>
                <th scope="col">{mt('Time')}</th>
                <th scope="col">{mt('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map(j => (
                <tr key={j.id}>
                  <th scope="row" className="sh-connections-what">
                    {what(j)}
                  </th>
                  <td>{connections.find(c => c.id === j.connectionId)?.label}</td>
                  <td>
                    <span className={`sh-chip${STATUS_CLASS[j.status]}`}>{mt(JOB_STATUS_LABEL[j.status])}</span>
                    {j.lastError && <p className="sh-muted sh-connections-reason">{serverText(mt, j.lastError)}</p>}
                  </td>
                  <td>{mt('{{n}} of {{max}}', { n: j.attempts, max: j.maxAttempts })}</td>
                  <td>
                    {j.nextRunAt && mt('Next try: {{time}}', { time: timeText(j.nextRunAt) })}
                    {j.finishedAt && timeText(j.finishedAt)}
                  </td>
                  <td>{button(j)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list && (
        <Pager
          page={page}
          limit={list.pageSize}
          total={list.total}
          onPage={next => set({ view: 'jobs', page: next })}
        />
      )}
    </div>
  );
}
