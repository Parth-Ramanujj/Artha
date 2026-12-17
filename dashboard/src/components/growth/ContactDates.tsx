import { useState } from 'react';
import { Search } from 'lucide-react';
import { useMt } from '../../i18n/marketing';
import { businessContactApi, type BusinessContact } from '../../services/api';
import { LoadError } from '../LoadError';

// Dates are stored as MM-DD; a date input needs a year, so a fixed leap year keeps 29 Feb valid.
const toInput = (md: string | null | undefined) => (md ? `2000-${md}` : '');
const fromInput = (v: string) => (v ? v.slice(-5) : null);

/** One date, saved on leaving the field or on Enter. The field keeps what was typed when that fails. */
function DateField({
  label,
  saved,
  onSave,
}: {
  label: string;
  saved: string | null | undefined;
  onSave: (value: string | null) => Promise<void>;
}) {
  const mt = useMt();
  const [error, setError] = useState<string | null>(null);

  const save = async (input: HTMLInputElement) => {
    // A half-typed date reads as empty, which would erase the saved one.
    if (input.validity.badInput) return setError(mt('Not saved yet: fill in the day, month and any year.'));
    const next = fromInput(input.value);
    setError(null);
    if (next === (saved || null)) return;
    try {
      await onSave(next);
    } catch (err) {
      setError(
        mt('Not saved: {{reason}}. Press Enter to try again.', {
          reason: err instanceof Error ? err.message : mt('something went wrong'),
        }),
      );
    }
  };

  return (
    <>
      <input
        className="input"
        type="date"
        aria-label={label}
        defaultValue={toInput(saved)}
        onBlur={e => void save(e.currentTarget)}
        onKeyDown={e => e.key === 'Enter' && void save(e.currentTarget)}
      />
      {error && (
        <div className="sa-error" role="alert">
          {error}
        </div>
      )}
    </>
  );
}

/** Find contacts and set their birthday / anniversary. */
export function ContactDates() {
  const mt = useMt();
  const [query, setQuery] = useState('');
  const [contacts, setContacts] = useState<BusinessContact[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const search = async () => {
    setNotice(null);
    try {
      setContacts(await businessContactApi.list({ search: query, limit: 25 }));
      setSearchError(null);
    } catch (err) {
      setSearchError(
        mt('Could not search your contacts: {{reason}}', {
          reason: err instanceof Error ? err.message : mt('something went wrong'),
        }),
      );
    }
  };

  const update = async (c: BusinessContact, patch: Partial<BusinessContact>) => {
    setNotice(null);
    await businessContactApi.update(c.id, patch);
    setContacts(list => list && list.map(x => (x.id === c.id ? { ...x, ...patch } : x)));
    setNotice(mt('Saved for {{name}}.', { name: `${c.name || c.phone}` }));
  };

  return (
    <fieldset>
      <legend>{mt('Customer dates')}</legend>
      <form
        className="sa-inline"
        onSubmit={e => {
          e.preventDefault();
          void search();
        }}
      >
        <input
          className="input"
          placeholder={mt('Search name or number')}
          value={query}
          aria-label={mt('Search contacts')}
          onChange={e => setQuery(e.target.value)}
        />
        <button className="btn btn-secondary" type="submit">
          <Search size={14} /> {mt('Search')}
        </button>
      </form>
      {searchError && <LoadError message={searchError} onRetry={() => void search()} />}
      {notice && (
        <p className="sa-notice" role="status">
          {notice}
        </p>
      )}
      {contacts?.length === 0 && <p className="sa-help">{mt('No contacts found.')}</p>}
      {!!contacts?.length && (
        <div className="sa-table-wrap">
          <table className="sa-table">
            <thead>
              <tr>
                <th>{mt('Contact')}</th>
                <th>{mt('Birthday')}</th>
                <th>{mt('Anniversary')}</th>
              </tr>
            </thead>
            <tbody>
              {contacts.map(c => (
                <tr key={c.id}>
                  <td>
                    {c.name || '–'}
                    <div className="sa-muted">{c.phone || c.waContactId}</div>
                  </td>
                  <td>
                    <DateField
                      label={mt('Birthday of {{name}}', { name: `${c.name || c.phone}` })}
                      saved={c.birthday}
                      onSave={birthday => update(c, { birthday })}
                    />
                  </td>
                  <td>
                    <DateField
                      label={mt('Anniversary of {{name}}', { name: `${c.name || c.phone}` })}
                      saved={c.anniversary}
                      onSave={anniversary => update(c, { anniversary })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="sa-help">
        {mt(
          'A date is saved when you leave the field or press Enter. Only the day and month are used; the year is ignored.',
        )}
      </p>
    </fieldset>
  );
}
