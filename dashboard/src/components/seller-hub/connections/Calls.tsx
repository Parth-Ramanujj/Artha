import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { useMt } from '../../../i18n/marketing';
import { useFilters } from '../hub';
import { Pager } from '../kit';
import { serverText } from '../texts/serverText';
import { CONNECTIONS, connectionsApi } from './api';
import { ConnectionSelect, type ShownConnection } from './ConnectionSelect';
import { timeText } from './labels';

/** Every call to a marketplace, for when its support asks. */
export function Calls({ connections, connectionId }: ShownConnection) {
  const mt = useMt();
  const { page, set } = useFilters();
  const filter = { connectionId, page };
  const calls = useQuery({
    queryKey: [...CONNECTIONS, 'calls', filter],
    queryFn: () => connectionsApi.calls(filter),
    placeholderData: keepPreviousData,
  });
  const list = calls.data;
  return (
    <>
      <div className="sh-bar">
        <ConnectionSelect connections={connections} connectionId={connectionId} />
      </div>
      <p className="sh-muted sh-connections-help">
        {mt(
          'Every call from Artha to a marketplace, for when their support asks. No secrets are kept here. The practice marketplace makes no calls.',
        )}
      </p>
      {calls.error && (
        <LoadError
          message={mt('Could not load the log: {{reason}}', { reason: serverText(mt, calls.error.message) })}
          onRetry={() => void calls.refetch()}
        />
      )}
      {!list && !calls.error && <p role="status">{mt('Loading…')}</p>}
      {list && !list.items.length && <p className="sh-muted">{mt('No calls yet.')}</p>}
      {list && list.items.length > 0 && (
        <div className="sh-table-wrap" role="region" aria-label={mt('Technical log')} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{mt('Time')}</th>
                <th scope="col">{mt('Connection')}</th>
                <th scope="col">{mt('Method')}</th>
                <th scope="col">{mt('Address')}</th>
                <th scope="col">{mt('Status')}</th>
                <th scope="col" className="sh-num">
                  {mt('Took')}
                </th>
                <th scope="col">{mt('Request id')}</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map(c => (
                <tr key={c.id}>
                  <td>{timeText(c.createdAt)}</td>
                  <td>{connections.find(x => x.id === c.connectionId)?.label}</td>
                  <td>{c.method}</td>
                  <td className="sh-connections-url">{c.url}</td>
                  <td>
                    <span
                      className={`sh-chip ${c.status === null || c.status >= 400 ? 'is-error' : c.status < 300 ? 'is-ready' : ''}`}
                    >
                      {c.status ?? mt('No answer')}
                    </span>
                  </td>
                  <td className="sh-num">{c.durationMs.toLocaleString('en-IN')} ms</td>
                  <td className="sh-connections-url">{c.requestId}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list && <Pager page={page} limit={list.pageSize} total={list.total} onPage={next => set({ page: next })} />}
    </>
  );
}
