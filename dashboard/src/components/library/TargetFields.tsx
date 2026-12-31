import { useSessionsQuery } from '../../hooks/queries';
import { useMt } from '../../i18n/marketing';
import type { LibraryTarget } from '../../types/library';
import { LoadError } from '../LoadError';
import { parseChats } from './format';

interface Props {
  value: LibraryTarget;
  chatsText: string;
  onChange: (value: LibraryTarget) => void;
  onChatsText: (text: string) => void;
}

/** Where a post goes: which number sends it, WhatsApp Status, and which chats. */
export function TargetFields({ value, chatsText, onChange, onChatsText }: Props) {
  const mt = useMt();
  const { data: sessions = [], isError, refetch } = useSessionsQuery();
  const chats = parseChats(chatsText).length;
  const statuses: Record<string, string> = {
    created: mt('created'),
    idle: mt('idle'),
    initializing: mt('initializing'),
    connecting: mt('connecting'),
    authenticating: mt('authenticating'),
    qr_ready: mt('qr_ready'),
    disconnected: mt('disconnected'),
    action_required: mt('action_required'),
    failed: mt('failed'),
  };
  return (
    <fieldset>
      <legend>{mt('Where to post')}</legend>
      <label>
        {mt('WhatsApp number')}
        <select
          className="input"
          value={value.sessionId}
          onChange={e => onChange({ ...value, sessionId: e.target.value })}
        >
          <option value="">{mt('Choose a number')}</option>
          {sessions.map(s => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.status === 'ready' ? '' : ` (${statuses[s.status] ?? s.status})`}
            </option>
          ))}
        </select>
      </label>
      {isError && !sessions.length && (
        <LoadError message={mt('Could not load your WhatsApp numbers.')} onRetry={() => void refetch()} />
      )}
      <label className="sa-check">
        <input
          type="checkbox"
          checked={value.postToStatus}
          onChange={e => onChange({ ...value, postToStatus: e.target.checked })}
        />
        {mt('Post to my WhatsApp Status')}
      </label>
      <label>
        {mt('Also send as a message to (phone numbers with country code, or group ids; one per line)')}
        <textarea
          className="input"
          rows={4}
          placeholder={'919876543210\n919812345678\n1203630xxxxxxxx@g.us'}
          value={chatsText}
          onChange={e => onChatsText(e.target.value)}
        />
      </label>
      <p className="sa-help">
        {chats ? `${mt('{{n}} chat(s).', { n: chats })} ` : ''}
        {mt('Messages go out a couple of seconds apart; contacts who opted out (DND) are skipped.')}
      </p>
    </fieldset>
  );
}
