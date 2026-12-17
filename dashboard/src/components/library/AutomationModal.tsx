import { useState } from 'react';
import { Modal } from '../Modal';
import { useMt } from '../../i18n/marketing';
import { libraryApi } from '../../services/api';
import type { LibraryAutomation, LibraryItem, LibrarySchedule, LibraryTarget } from '../../types/library';
import { TargetFields } from './TargetFields';
import { dayNames, isFinished, parseChats } from './format';

const browserZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';

/** ISO instant → value for <input type="datetime-local"> in the browser's zone. */
function toLocalInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

interface Props {
  automation: LibraryAutomation | null;
  items: LibraryItem[];
  /** Pre-picked posts when scheduling from a post card. */
  initialItemIds?: string[];
  onClose: () => void;
  onSaved: () => void;
}

/** Create/edit an automation: which posts, where, and when (once, daily or weekly). */
export function AutomationModal({ automation, items, initialItemIds, onClose, onSaved }: Props) {
  const mt = useMt();
  const a = automation;
  const [name, setName] = useState(a?.name ?? '');
  const [itemIds, setItemIds] = useState<string[]>(a?.itemIds ?? initialItemIds ?? []);
  const [target, setTarget] = useState<LibraryTarget>({
    sessionId: a?.sessionId ?? '',
    postToStatus: a?.postToStatus ?? true,
    chatIds: a?.chatIds ?? [],
  });
  const [chats, setChats] = useState((a?.chatIds ?? []).map(c => c.replace(/@c\.us$/, '')).join('\n'));
  const [kind, setKind] = useState<LibrarySchedule['kind']>(a?.schedule.kind ?? 'daily');
  const [at, setAt] = useState(toLocalInput(a?.schedule.at));
  const [time, setTime] = useState(a?.schedule.time ?? '09:00');
  const [days, setDays] = useState<number[]>(a?.schedule.days ?? [1, 3, 5]);
  const [timezone] = useState(a?.schedule.timezone ?? browserZone());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A finished one-time automation starts again with its new time; one paused on purpose stays paused.
  const enabled = !a || a.enabled || isFinished(a);

  const typeNames = { text: mt('text'), image: mt('image'), video: mt('video') };

  const toggleItem = (id: string) => setItemIds(ids => (ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]));
  const toggleDay = (d: number) => setDays(ds => (ds.includes(d) ? ds.filter(x => x !== d) : [...ds, d]));

  const save = async () => {
    // "not after now" also catches an empty or half-typed date
    if (kind === 'once' && !(new Date(at) > new Date())) return setError(mt('Pick a date and time in the future.'));
    setBusy(true);
    setError(null);
    const schedule: LibrarySchedule =
      kind === 'once'
        ? { kind, at: at ? new Date(at).toISOString() : '', timezone }
        : { kind, time, timezone, ...(kind === 'weekly' ? { days } : {}) };
    try {
      await libraryApi.saveAutomation(
        { name, itemIds, ...target, chatIds: parseChats(chats), schedule, enabled },
        a?.id,
      );
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : mt('Could not save'));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={a ? mt('Edit automation') : mt('New automation')}
      onClose={onClose}
      footer={
        <>
          <button className="btn btn-secondary" onClick={onClose}>
            {mt('Cancel')}
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !name.trim() || !itemIds.length || !target.sessionId}
            onClick={() => void save()}
          >
            {busy ? mt('Saving…') : mt('Save automation')}
          </button>
        </>
      }
    >
      <div className="sa-form">
        <label>
          {mt('Name')}
          <input
            className="input"
            placeholder={mt('e.g. Good morning status')}
            value={name}
            maxLength={200}
            onChange={e => setName(e.target.value)}
          />
        </label>

        <fieldset>
          <legend>{mt('Posts ({{n}} picked)', { n: itemIds.length })}</legend>
          <p className="sa-help">{mt('Pick one, or several to rotate: each run posts the next one in the list.')}</p>
          {items.length ? (
            <ul className="lib-pick">
              {items.map(item => (
                <li key={item.id}>
                  <label className="sa-check">
                    <input type="checkbox" checked={itemIds.includes(item.id)} onChange={() => toggleItem(item.id)} />
                    <span className="sa-ellipsis">{item.title}</span>
                    <span className="sa-chip">{typeNames[item.type]}</span>
                    {item.category && <span className="sa-chip">{mt(item.category)}</span>}
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sa-warn">{mt('Create a post first.')}</p>
          )}
        </fieldset>

        <TargetFields value={target} chatsText={chats} onChange={setTarget} onChatsText={setChats} />

        <fieldset>
          <legend>{mt('When')}</legend>
          <div className="sa-grid">
            <label>
              {mt('Repeat')}
              <select className="input" value={kind} onChange={e => setKind(e.target.value as LibrarySchedule['kind'])}>
                <option value="once">{mt('Once')}</option>
                <option value="daily">{mt('Every day')}</option>
                <option value="weekly">{mt('Some days of the week')}</option>
              </select>
            </label>
            {kind === 'once' ? (
              <label>
                {mt('Date and time')}
                <input className="input" type="datetime-local" value={at} onChange={e => setAt(e.target.value)} />
              </label>
            ) : (
              <label>
                {mt('Time')}
                <input className="input" type="time" value={time} onChange={e => setTime(e.target.value)} />
              </label>
            )}
          </div>
          {kind === 'weekly' && (
            <div className="sa-row-actions" role="group" aria-label={mt('Days of the week')}>
              {dayNames(mt).map((d, i) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={days.includes(i)}
                  className={days.includes(i) ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}
                  onClick={() => toggleDay(i)}
                >
                  {d}
                </button>
              ))}
            </div>
          )}
          <p className="sa-help">{mt('Times are in {{timezone}}.', { timezone })}</p>
          {!enabled && (
            <p className="sa-help">
              {mt('This automation is paused and stays paused. Press Resume in the list to start it.')}
            </p>
          )}
        </fieldset>

        {error && (
          <p className="sa-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
