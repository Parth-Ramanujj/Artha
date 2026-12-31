import { useSessionsQuery } from '../../hooks/queries';
import { useMt } from '../../i18n/marketing';
import { LoadError } from '../LoadError';

/** "Send from" WhatsApp number picker shared by the Greetings and Summary tabs. */
export function SessionPicker({ value, onChange }: { value: string | null; onChange: (id: string) => void }) {
  const mt = useMt();
  const { data: sessions = [], isError, refetch } = useSessionsQuery();
  return (
    <>
      <label>
        {mt('Send from')}
        <select className="input" value={value ?? ''} onChange={e => onChange(e.target.value)}>
          <option value="">{mt('Choose a WhatsApp number…')}</option>
          {sessions.map(s => (
            <option key={s.id} value={s.id}>
              {s.name} {s.phone ? `(+${s.phone})` : ''}
            </option>
          ))}
        </select>
      </label>
      {isError && !sessions.length && (
        <LoadError message={mt('Could not load your WhatsApp numbers.')} onRetry={() => void refetch()} />
      )}
    </>
  );
}
