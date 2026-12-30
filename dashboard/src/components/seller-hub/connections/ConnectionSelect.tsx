import { useMt } from '../../../i18n/marketing';
import { useFilters } from '../hub';
import type { Connection } from './types';

export interface ShownConnection {
  connections: Connection[];
  /** Empty: all of them. */
  connectionId: string;
}

/** Which connection the updates or the log are of, kept in the address. */
export function ConnectionSelect({ connections, connectionId }: ShownConnection) {
  const mt = useMt();
  const { set } = useFilters();
  return (
    <select
      className="sh-select sh-inline sh-connections-select"
      aria-label={mt('Connection')}
      value={connectionId}
      onChange={e => set({ connection: e.target.value })}
    >
      <option value="">{mt('All connections')}</option>
      {connections.map(c => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </select>
  );
}
