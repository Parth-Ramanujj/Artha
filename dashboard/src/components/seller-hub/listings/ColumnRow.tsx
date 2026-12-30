import { memo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { headingId, type ColumnForm } from './logic';
import type { ListingField } from './types';

interface Props {
  column: ColumnForm;
  fields: ListingField[];
  onChange: (id: number, patch: Partial<ColumnForm>) => void;
  onRemove: (id: number) => void;
}

/** One column: its heading, what goes in, and words to change. memo: a template can have 300 of them. */
export const ColumnRow = memo(function ColumnRow({ column, fields, onChange, onRemove }: Props) {
  const mt = useMt();
  const [open, setOpen] = useState(false);
  const { id, name, words } = column;
  const label = (text: string) => `${text}: ${name}`;
  const setWord = (at: number, pair: [string, string]) =>
    onChange(id, { words: words.map((w, n) => (n === at ? pair : w)) });
  return (
    <li className="sh-listings-column">
      <div className="sh-listings-column-main">
        <input
          id={headingId(id)}
          className="input"
          maxLength={300}
          aria-label={mt('Heading in the file')}
          placeholder={mt('Heading in the file')}
          value={name}
          onChange={e => onChange(id, { name: e.target.value })}
        />
        <select
          className="sh-select"
          aria-label={label(mt('From the catalog'))}
          value={column.field ?? ''}
          onChange={e => onChange(id, { field: e.target.value || null })}
        >
          <option value="">{mt('Nothing from the catalog')}</option>
          {fields.map(f => (
            <option key={f.key} value={f.key}>
              {f.label}
            </option>
          ))}
        </select>
        <input
          className="input"
          maxLength={500}
          aria-label={label(mt('Fixed text'))}
          placeholder={column.field ? mt('Fixed text, if it is empty') : mt('Fixed text')}
          value={column.fixed}
          onChange={e => onChange(id, { fixed: e.target.value })}
        />
        <label className="sh-listings-tick">
          <input
            type="checkbox"
            aria-label={label(mt('Must be filled in'))}
            checked={column.required}
            onChange={e => onChange(id, { required: e.target.checked })}
          />
          {mt('Must be filled in')}
        </label>
        <button
          type="button"
          className="btn btn-secondary sh-small"
          aria-expanded={open}
          aria-label={label(`${mt('Change words')} (${words.length})`)}
          onClick={() => setOpen(!open)}
        >
          {mt('Change words')} ({words.length})
        </button>
        <button
          type="button"
          className="btn btn-secondary sh-small"
          aria-label={label(mt('Remove'))}
          onClick={() => onRemove(id)}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="sh-listings-words">
          <p className="sh-muted">
            {mt('Where the marketplace wants another word than your catalog has. Example: Red becomes RED.')}
          </p>
          {words.map(([own, theirs], n) => (
            <div className="sh-row" key={n}>
              <input
                className="input"
                maxLength={200}
                aria-label={mt('Word {{n}} in the catalog', { n: n + 1 })}
                placeholder={mt('In the catalog')}
                value={own}
                onChange={e => setWord(n, [e.target.value, theirs])}
              />
              <span aria-hidden="true">→</span>
              <input
                className="input"
                maxLength={200}
                aria-label={mt('Word {{n}} in the file', { n: n + 1 })}
                placeholder={mt('In the file')}
                value={theirs}
                onChange={e => setWord(n, [own, e.target.value])}
              />
              <button
                type="button"
                className="btn btn-secondary sh-small"
                aria-label={mt('Remove word {{n}}', { n: n + 1 })}
                onClick={e => {
                  e.currentTarget.closest('.sh-listings-words')?.querySelector<HTMLElement>('.is-add')?.focus();
                  onChange(id, { words: words.filter((_, i) => i !== n) });
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-secondary sh-small is-add"
            onClick={() => onChange(id, { words: [...words, ['', '']] })}
          >
            <Plus size={14} aria-hidden="true" /> {mt('Add a word')}
          </button>
        </div>
      )}
    </li>
  );
});
