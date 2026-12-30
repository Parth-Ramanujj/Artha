import { useQuery } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { PageTabs } from '../../growth/PageTabs';
import { useMt } from '../../../i18n/marketing';
import { useFilters } from '../hub';
import { keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { Accounts } from './Accounts';
import { CONNECTIONS, connectionsApi } from './api';
import { Calls } from './Calls';
import { Jobs } from './Jobs';
import { VIEW_LABEL, type View } from './labels';
import './connections.css';

/** The accounts at marketplaces, what goes there and comes from there, and the log of the calls. */
export default function ConnectionsTab() {
  const mt = useMt();
  const { get, set } = useFilters();
  const connections = useQuery({ queryKey: [...CONNECTIONS, 'list'], queryFn: connectionsApi.list });
  const adapters = useQuery({ queryKey: [...CONNECTIONS, 'adapters'], queryFn: connectionsApi.adapters });
  const asked = get('view');
  // An alert links to connections?jobs=dead, without a view.
  const view = asked in VIEW_LABEL ? (asked as View) : get('jobs') ? 'jobs' : 'accounts';
  const loginError = get('loginError');
  const wanted = get('connection');

  const panel = () => {
    const failed = [connections, adapters].find(q => q.error && !q.data);
    if (failed)
      return (
        <LoadError
          message={mt('Could not load the connections: {{reason}}', { reason: serverText(mt, failed.error!.message) })}
          onRetry={() => void failed.refetch()}
        />
      );
    if (!connections.data || !adapters.data) return <p role="status">{mt('Loading…')}</p>;
    // One that was deleted, or that an old link names, is none.
    const shown = {
      connections: connections.data,
      connectionId: connections.data.find(c => c.id === wanted)?.id ?? '',
    };
    if (view === 'jobs') return <Jobs {...shown} />;
    if (view === 'calls') return <Calls {...shown} />;
    return <Accounts connections={connections.data} adapters={adapters.data} />;
  };

  return (
    <>
      <div role="status">
        {(loginError || get('login') === 'done') && (
          <p className={`sh-note${loginError ? ' is-warn' : ''}`}>
            {loginError
              ? mt('The login at the marketplace did not work: {{reason}}', { reason: serverText(mt, loginError) })
              : mt('You are logged in at the marketplace. Below you see whether the connection works.')}{' '}
            <button
              type="button"
              className="btn btn-secondary sh-small"
              onClick={() => set({ login: null, loginError: null })}
            >
              {mt('Close')}
            </button>
          </p>
        )}
      </div>
      <PageTabs
        tabs={keysOf(VIEW_LABEL).map(id => ({ id, label: mt(VIEW_LABEL[id]) }))}
        value={view}
        onChange={id => id !== view && set({ view: id, jobs: null, type: null, login: null, loginError: null })}
        label={mt('Connections')}
        prefix="sh-sub"
        panelId="sh-connections-panel"
      />
      <div role="tabpanel" id="sh-connections-panel" aria-labelledby={`tab-${view}`}>
        {panel()}
      </div>
    </>
  );
}
